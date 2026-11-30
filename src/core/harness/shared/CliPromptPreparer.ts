import * as crypto from "crypto";
import * as fs from "fs/promises";
import * as path from "path";
import {
  isParentPriorContext,
  type HarnessId,
  type PromptStep,
} from "../../../types/CtrlYokeTypes";
import type { WorkflowContext } from "../../../types/WorkflowContextTypes";
import {
  PromptFileSplitter,
  type SplitConfig,
} from "../../../utils/PromptFileSplitter";
import {
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  CAPABILITY_VERIFICATION_STATUSES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  CTRLYOKE_MCP_MODES,
  EXECUTION_MODES,
  INLINE_GENERATED_PROMPT_ROOT_TAG,
  INLINE_GENERATED_PROMPT_USER_SECTION_TAG,
  MAX_INLINE_GENERATED_PROMPT_CHARS,
  ESTIMATED_CHARS_PER_TOKEN,
  MCP_SKILL_NAMES,
  MAX_CONTENT_SIZE,
  MAX_PREVIEW_BODY_BYTES,
  PRIOR_CONTEXT_DETAILS,
  PRIOR_CONTEXT_KEYWORDS,
  PARENT_OUTPUT_UNAVAILABLE_MESSAGE,
  PREVIEW_PROMPT_CATEGORIES,
  PREVIEW_TRUNCATION_REASONS,
  PROMPT_DIAGNOSTIC_CODES,
  TEMP_FILE_CATEGORIES,
  CTRLYOKE_SLASH_TOKEN_KINDS,
  type PromptDiagnosticCode,
  type PreviewPromptCategory,
} from "../../../types/DashboardConstants";
import type { ResolvedProperties } from "../../../utils/SettingsPropertyResolver";
import { TempFileManager } from "../../../utils/TempFileManager";
import { Log } from "../../../utils/Log";
import { ConfigurationUtils } from "../../../utils/ConfigurationUtils";
import { ctrlYokeToolFamilies } from "./HarnessAdapterUtils";
import {
  fenceLiteral,
  isParentPriorContextRef,
  LITERAL_FENCE_INFO,
  parseInlinePriorContextRefs,
} from "../../../utils/FileReferenceParser";
import { substituteConditionOutputRefs } from "../../ConditionOutputRefs";
import {
  getEffectiveSecretGrants,
  parseSecretReferences,
} from "../../../utils/SecretReferenceParser";
import { getProcessMapSecretNames } from "../../../utils/SecretResolver";
import { ResumeAttachmentResolver } from "../../../utils/ResumeAttachmentResolver";
import type { SessionAttachments } from "../../../utils/SessionAttachmentLedger";
import { AgentExpander } from "../../../utils/AgentExpander";
import {
  scanCtrlYokeSlashTokens,
  rewriteCtrlYokeSlashTokens,
} from "../../../utils/CtrlYokeSlashTokens";
import { SkillDiscovery } from "../../../utils/SkillDiscovery";
import {
  estimateFileTokens,
  type FileTokenEstimate,
} from "../../../utils/FileTokenEstimator";
import type {
  PriorContextItem,
  PromptSections,
} from "../../HarnessIntegration";
import { SLASH_COMMAND_TOKEN_PATTERN } from "../../HarnessIntegration";
import { inlinePriorContextRefToSelection } from "../../../utils/PriorContextMerge";
import {
  findConditionOutputRefs,
  findContextReferenceMatches,
  findInlinePriorContextRefs,
} from "../../../utils/PromptReferenceScanner";
import type {
  CategorizedPromptPreview,
  CategorizedPromptSectionPreview,
} from "../../../types/ExecutionPreviewTypes";
import type {
  CompatibilityDiagnostic,
  CompatibilityDiagnosticSeverity,
} from "../../../types/CompatibilityTypes";
import type { PreparedMutation } from "./interfaces/PreparedMutation";
import { truncateUtf8 } from "../../../utils/Utf8Truncate";

/** Added to headless prompts so agents wait for work that must outlive a turn. */
export const HEADLESS_EXECUTION_NOTE =
  "This headless session ends when you end your turn, and any background commands are stopped with it. Wait for long-running commands in the foreground before ending your turn.";

export interface PlannedPromptFile {
  readonly path: string;
  readonly category: (typeof TEMP_FILE_CATEGORIES)[keyof typeof TEMP_FILE_CATEGORIES];
  readonly reference: string;
  readonly content: string;
  readonly chunkIndex: number;
}

export interface PromptFileResult {
  tempFilePaths: string[];
  promptWithInstruction: string;
  diagnostics: readonly CompatibilityDiagnostic[];
  imageFileRefs: readonly string[];
  attachedSkills: readonly string[];
}

/** Pure categorized prompt preparation plus deferred temp-file mutations. */
export interface PromptPreparationPlan {
  readonly tempFilePaths: string[];
  readonly promptWithInstruction: string;
  readonly files: readonly PlannedPromptFile[];
  readonly mutations: readonly PreparedMutation[];
  readonly promptPreview: CategorizedPromptPreview;
  readonly diagnostics: readonly CompatibilityDiagnostic[];
  /** Resolved images included in the outgoing prompt. */
  readonly imageFileRefs: readonly string[];
  readonly attachedSkills: readonly string[];
}

export interface CliPromptPreparerDeps {
  shouldOmitPreviouslyAttachedAgentsAndSkillsOnResume: () => boolean;
  /** Attachments a session received outside the current run. */
  getSessionAttachments?: (
    harness: HarnessId,
    sessionId: string
  ) => Promise<SessionAttachments | undefined>;
  buildPromptSections: (
    prompt: PromptStep,
    resolvedAgent?: string,
    resolvedSkills?: string[],
    workflowContext?: WorkflowContext
  ) => Promise<PromptSections>;
  extractLeadingSlashCommand: (promptText: string) => string | null;
  isSimplePrompt: (promptText: string) => boolean;
  canSendToRunningTerminal?: (promptText: string) => boolean;
  buildPriorContextXmlFromItems: (items: PriorContextItem[]) => string;
  getWorkspaceRoot: () => string | undefined;
  getTempFileSplitConfig: () => SplitConfig | undefined;
  formatDirectFileRef: (absolutePath: string) => string;
  formatTempFileRef: (
    tempMgr: TempFileManager,
    absolutePath: string,
    category: (typeof TEMP_FILE_CATEGORIES)[keyof typeof TEMP_FILE_CATEGORIES]
  ) => string;
  formatCategorizedReferences: (
    agentRefs: string[],
    skillRefs: string[],
    directRefs: string[],
    contextRefs: string[],
    excerptRefs: string[],
    promptRefs: string[],
    secretRefs: string[]
  ) => string;
  shouldInlineGeneratedPromptOnStdin?: () => boolean;
  transformInlinedGeneratedPrompt?: (text: string) => string;
  requiresNonSlashInlinePromptPrefix?: boolean;
  /** Resolve a name without exposing its value to prompt preparation. */
  isSecretAvailable?: (name: string) => Promise<boolean>;
}

export interface CliPromptPreparationOptions {
  omitHeadlessExecutionNote?: boolean;
}

export class CliPromptPreparer {
  constructor(private readonly deps: CliPromptPreparerDeps) {}

  /**
   * Compute the exact categorized payload without creating any temp file.
   * Referenced files are inspected with stat only; inline payloads are split
   * into the same chunks that live execution writes.
   */
  async planPrompt(
    prompt: PromptStep,
    workflowContext: WorkflowContext | undefined,
    resolvedProperties: ResolvedProperties | undefined,
    resolvedSessionId: string | undefined,
    reuseRunningTerminal = false,
    options: CliPromptPreparationOptions = {}
  ): Promise<PromptPreparationPlan> {
    const conditionOutputSubstitution = substituteConditionOutputRefs(
      prompt.prompt.trim(),
      {
        preCondition: workflowContext?.preConditionResult,
        endCondition: workflowContext?.endConditionResult,
      },
      (value, authoredText) =>
        `\n${fenceLiteral(value, LITERAL_FENCE_INFO, authoredText)}\n`
    );
    const originalPromptText = conditionOutputSubstitution.text;
    const harnessId =
      resolvedProperties?.harness ?? ConfigurationUtils.getIntegrationMode();
    const executionMode =
      resolvedProperties?.executionMode ??
      ConfigurationUtils.getCliExecutionMode();
    const ctrlyokeMcpModeDiagnostics =
      resolvedProperties?.ctrlyokeMcpMode === CTRLYOKE_MCP_MODES.SKILL &&
      resolvedProperties !== undefined &&
      ctrlYokeToolFamilies(resolvedProperties).workflow
        ? [
            this.createDiagnostic(
              PROMPT_DIAGNOSTIC_CODES.CTRLYOKE_MCP_MODE_SKILL,
              harnessId,
              `ctrlyoke's MCP server is in skill mode, so the ${MCP_SKILL_NAMES.TOOLS} skill was attached instead of the native ctrlyoke MCP server.`
            ),
          ]
        : [];
    const promptForPreparation =
      originalPromptText === prompt.prompt.trim()
        ? prompt
        : { ...prompt, prompt: originalPromptText };
    const conditionOutputDiagnostics =
      conditionOutputSubstitution.unresolved.map((unresolved) =>
        this.createDiagnostic(
          PROMPT_DIAGNOSTIC_CODES.CONDITION_OUTPUT_UNAVAILABLE,
          harnessId,
          `Condition output reference "${unresolved.token}" is unavailable because no ${unresolved.phase} result has been recorded.`,
          COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
        )
      );
    const slashCommand =
      this.deps.extractLeadingSlashCommand(originalPromptText);
    const slashCommandMatch = originalPromptText.match(
      SLASH_COMMAND_TOKEN_PATTERN
    );
    const isPureSlashCommand =
      slashCommand !== null &&
      slashCommandMatch?.[0] === slashCommand &&
      originalPromptText.slice(slashCommand.length).trim() === "";

    if (isPureSlashCommand) {
      Log.debug(
        `[CliPromptPreparer] Slash command detected ("${slashCommand}") — skipping instruction assembly`
      );
      return this.createInlinePlan(originalPromptText, [
        ...conditionOutputDiagnostics,
        ...ctrlyokeMcpModeDiagnostics,
      ]);
    }

    const promptIndex = workflowContext?.promptIndex ?? 0;
    const allPrompts = workflowContext?.allPrompts ?? [prompt];
    const workspaceRoot = this.deps.getWorkspaceRoot();
    const shouldFilterResumeAttachments =
      !!resolvedSessionId &&
      this.deps.shouldOmitPreviouslyAttachedAgentsAndSkillsOnResume();
    const skillTokens = scanCtrlYokeSlashTokens(originalPromptText).filter(
      (token) => token.kind === CTRLYOKE_SLASH_TOKEN_KINDS.SKILL
    );
    const mcpTokens = scanCtrlYokeSlashTokens(originalPromptText).filter(
      (token) => token.kind === CTRLYOKE_SLASH_TOKEN_KINDS.MCP
    );
    const discoveredSkills = skillTokens.length
      ? await SkillDiscovery.discoverSkills(workspaceRoot)
      : [];
    const inlineSkillNames = [
      ...new Set(
        skillTokens
          .filter((token) =>
            SkillDiscovery.resolveCtrlYokeSkillInvocation(
              discoveredSkills,
              token.name,
              resolvedProperties?.harness,
              workspaceRoot
            )
          )
          .map((token) => token.name)
      ),
    ];
    const declaredAndInlineSkills = await AgentExpander.resolveEffectiveSkills(
      resolvedProperties?.skills,
      resolvedProperties?.agent,
      workspaceRoot,
      inlineSkillNames
    );
    const attachmentResolution = shouldFilterResumeAttachments
      ? ResumeAttachmentResolver.resolve({
          promptIndex,
          allPrompts,
          harness: resolvedProperties?.harness,
          resumeSession: true,
          resolvedSessionId,
          agent: resolvedProperties?.agent,
          skills: declaredAndInlineSkills,
          priorAttachments: await this.deps.getSessionAttachments?.(
            harnessId,
            resolvedSessionId
          ),
        })
      : {
          agent: resolvedProperties?.agent,
          skills: declaredAndInlineSkills,
        };
    const effectiveSkills = attachmentResolution.skills ?? [];
    const effectiveSkillResolution =
      effectiveSkills.length > 0 ? effectiveSkills : undefined;
    const resolvedMcpServerIds = new Set(
      (resolvedProperties?.mcpServers ?? []).map((server) =>
        typeof server === "string" ? server : server.id
      )
    );
    const inlineMcpNames = [
      ...new Set(
        mcpTokens
          .filter((token) => resolvedMcpServerIds.has(token.name))
          .map((token) => token.name)
      ),
    ];
    const inlineSecretNames = [
      ...new Set(
        parseSecretReferences(originalPromptText).map(
          (reference) => reference.name
        )
      ),
    ];
    const secretNames = getEffectiveSecretGrants(
      prompt,
      resolvedProperties?.secrets,
      resolvedProperties
        ? getProcessMapSecretNames(resolvedProperties)
        : undefined
    );
    const unknownSecretNames = await this.findUnknownSecretNames(
      inlineSecretNames,
      resolvedProperties?.secrets
    );
    const inlineSkillDiagnostics = skillTokens
      .filter((token) => !inlineSkillNames.includes(token.name))
      .map((token) =>
        this.createDiagnostic(
          PROMPT_DIAGNOSTIC_CODES.UNKNOWN_SKILL_REFERENCE,
          harnessId,
          `Skill "${token.name}" referenced by ${token.raw} was not found among discovered skills.`
        )
      );
    const sections = await this.deps.buildPromptSections(
      promptForPreparation,
      attachmentResolution.agent,
      effectiveSkillResolution,
      workflowContext
    );
    // A skipped reference previously vanished from the outgoing prompt with
    // only a debug/warn log line — surface it as a real diagnostic so
    // "nothing to attach" and "attachment silently failed" are never
    // indistinguishable to the user.
    const unresolvedReferenceDiagnostics = sections.skippedReferences.map(
      (skipped) =>
        this.createDiagnostic(
          PROMPT_DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE,
          harnessId,
          `Reference "${skipped.ref}" could not be attached: ${skipped.reason}`
        )
    );
    const promptDiagnostics = [
      ...conditionOutputDiagnostics,
      ...ctrlyokeMcpModeDiagnostics,
      ...inlineSkillDiagnostics,
      ...unknownSecretNames.map((name) =>
        this.createDiagnostic(
          PROMPT_DIAGNOSTIC_CODES.UNKNOWN_SECRET_REFERENCE,
          harnessId,
          `Secret "${name}" referenced by !${name} is not available as a managed secret or environment variable.`,
          COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
        )
      ),
      ...unresolvedReferenceDiagnostics,
    ];
    const outgoingSections = {
      ...sections,
      userPromptText: rewriteCtrlYokeSlashTokens(
        sections.userPromptText,
        (token) =>
          (token.kind === CTRLYOKE_SLASH_TOKEN_KINDS.SKILL &&
            inlineSkillNames.includes(token.name)) ||
          (token.kind === CTRLYOKE_SLASH_TOKEN_KINDS.MCP &&
            inlineMcpNames.includes(token.name))
      ),
    };
    const noteFreeUserPromptText = outgoingSections.userPromptText;
    if (
      resolvedProperties?.executionMode === EXECUTION_MODES.HEADLESS &&
      !options.omitHeadlessExecutionNote
    ) {
      outgoingSections.userPromptText = `${outgoingSections.userPromptText.trimEnd()} ${HEADLESS_EXECUTION_NOTE}`;
    }

    const resolvedPriorContext = resolvedProperties?.priorContext;
    const inlineRefs = parseInlinePriorContextRefs(
      outgoingSections.userPromptText
    ).map((match) => match.ref);
    // Parent output resolves from the launch snapshot, which does not exist
    // yet: fail the step rather than inject nothing.
    if (
      isParentPriorContext(resolvedPriorContext) ||
      inlineRefs.some(isParentPriorContextRef)
    ) {
      throw new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE);
    }
    const hasPriorContext =
      (resolvedPriorContext !== undefined &&
        resolvedPriorContext !== PRIOR_CONTEXT_KEYWORDS.NONE) ||
      inlineRefs.length > 0;
    const hasExtras =
      !!sections.agentContent ||
      !!sections.skillContent ||
      sections.directFileRefs.length > 0 ||
      !!sections.excerptContent ||
      hasPriorContext ||
      inlineSkillNames.length > 0 ||
      secretNames.length > 0;
    const inlineCheck = this.makeInlineCheck(reuseRunningTerminal);

    const hasExpandableReferences =
      findContextReferenceMatches(originalPromptText).length > 0 ||
      findInlinePriorContextRefs(originalPromptText).length > 0 ||
      findConditionOutputRefs(originalPromptText).length > 0 ||
      scanCtrlYokeSlashTokens(originalPromptText).length > 0;
    const hasSlashCommandArguments =
      slashCommand !== null &&
      slashCommandMatch?.[0] === slashCommand &&
      originalPromptText.slice(slashCommand.length).trim().length > 0;

    if (
      hasSlashCommandArguments &&
      !/[\r\n]/.test(originalPromptText) &&
      originalPromptText === noteFreeUserPromptText &&
      inlineCheck(originalPromptText) &&
      !hasExtras &&
      !hasExpandableReferences &&
      !resolvedProperties?.agent &&
      !resolvedProperties?.skills?.length &&
      !attachmentResolution.agent &&
      effectiveSkills.length === 0 &&
      secretNames.length === 0
    ) {
      return this.createInlinePlan(originalPromptText, promptDiagnostics);
    }

    if (
      slashCommand === null &&
      !hasExtras &&
      inlineCheck(outgoingSections.userPromptText)
    ) {
      return {
        ...this.createInlinePlan(
          outgoingSections.userPromptText,
          promptDiagnostics
        ),
        attachedSkills: [...effectiveSkills],
      };
    }

    // Built once here so the disclosure count (§6) reads the actual copy
    // mutations rather than re-deriving them from any plan's mutation list —
    // a categorized plan also carries temp-file mutations it must not count.
    const sourceRuntimeCopyMutations =
      await this.createSourceRuntimeCopyMutations(
        outgoingSections.sourceRuntimeCopies
      );
    const copiedSourceRuntimeCopies =
      outgoingSections.sourceRuntimeCopies.filter((copy) =>
        sourceRuntimeCopyMutations.some(
          (mutation) => mutation.path === copy.destinationPath
        )
      );

    // Preserve the live fast path: direct references remain inline when the
    // rest of the prompt is safe to send as-is.
    if (
      slashCommand === null &&
      outgoingSections.directFileRefs.length > 0 &&
      !outgoingSections.agentContent &&
      !outgoingSections.skillContent &&
      !outgoingSections.excerptContent &&
      !hasPriorContext &&
      secretNames.length === 0 &&
      inlineCheck(outgoingSections.userPromptText)
    ) {
      const plan = await this.createInlinePlanWithReferences(
        outgoingSections.userPromptText,
        outgoingSections.directFileRefs,
        outgoingSections.imageFileRefs,
        harnessId,
        sourceRuntimeCopyMutations
      );
      return {
        ...this.withDiagnostics(
          this.withSourceRuntimeDisclosure(
            plan,
            outgoingSections.sourceRuntimeReadReferences,
            copiedSourceRuntimeCopies,
            harnessId
          ),
          promptDiagnostics
        ),
        attachedSkills: [...effectiveSkills],
      };
    }

    const contextItems = hasPriorContext
      ? workflowContext?.resolvePriorContextItems
        ? await workflowContext.resolvePriorContextItems(
            [
              ...(resolvedPriorContext &&
              resolvedPriorContext !== PRIOR_CONTEXT_KEYWORDS.NONE
                ? [
                    {
                      context: resolvedPriorContext,
                      detail:
                        workflowContext?.resolvedProperties
                          ?.priorContextDetail ?? PRIOR_CONTEXT_DETAILS.FULL,
                    },
                  ]
                : []),
              ...inlineRefs.map((ref) => inlinePriorContextRefToSelection(ref)),
            ],
            allPrompts,
            workflowContext.groupStartBoundary ?? promptIndex
          )
        : []
      : [];
    const resolvedContextContent =
      contextItems.length > 0
        ? this.deps.buildPriorContextXmlFromItems(contextItems)
        : undefined;

    const plan = await this.createCategorizedPromptPlan(
      outgoingSections,
      workflowContext,
      resolvedContextContent,
      hasPriorContext,
      harnessId,
      sourceRuntimeCopyMutations,
      secretNames,
      effectiveSkills,
      executionMode === EXECUTION_MODES.HEADLESS &&
        (this.deps.shouldInlineGeneratedPromptOnStdin?.() ?? false)
    );
    const planWithDiagnostics = this.withDiagnostics(
      this.withSourceRuntimeDisclosure(
        plan,
        outgoingSections.sourceRuntimeReadReferences,
        copiedSourceRuntimeCopies,
        harnessId
      ),
      promptDiagnostics
    );
    if (!slashCommand) {
      return planWithDiagnostics;
    }
    return {
      ...planWithDiagnostics,
      promptWithInstruction: `${slashCommand} ${planWithDiagnostics.promptWithInstruction.trimStart()}`,
    };
  }

  /** Apply a plan for real execution while retaining the legacy result shape. */
  async preparePrompt(
    prompt: PromptStep,
    workflowContext: WorkflowContext | undefined,
    resolvedProperties: ResolvedProperties | undefined,
    resolvedSessionId: string | undefined,
    reuseRunningTerminal = false,
    options: CliPromptPreparationOptions = {}
  ): Promise<PromptFileResult> {
    const plan = await this.planPrompt(
      prompt,
      workflowContext,
      resolvedProperties,
      resolvedSessionId,
      reuseRunningTerminal,
      options
    );
    const appliedMutations: PreparedMutation[] = [];
    try {
      for (const mutation of plan.mutations) {
        await mutation.apply();
        appliedMutations.push(mutation);
      }
    } catch (error) {
      for (const mutation of appliedMutations.reverse()) {
        await mutation.restore?.();
      }
      throw error;
    }
    return {
      tempFilePaths: [...plan.tempFilePaths],
      promptWithInstruction: plan.promptWithInstruction,
      diagnostics: plan.diagnostics,
      imageFileRefs: plan.imageFileRefs,
      attachedSkills: plan.attachedSkills,
    };
  }

  /** Returns the appropriate inline-check function based on execution mode. */
  private makeInlineCheck(
    reuseRunningTerminal: boolean
  ): (text: string) => boolean {
    return reuseRunningTerminal && this.deps.canSendToRunningTerminal
      ? this.deps.canSendToRunningTerminal
      : this.deps.isSimplePrompt;
  }

  private createInlinePlan(
    promptText: string,
    diagnostics: readonly CompatibilityDiagnostic[] = []
  ): PromptPreparationPlan {
    const body = this.createBodySection(
      PREVIEW_PROMPT_CATEGORIES.PROMPT_TEXT,
      promptText,
      0,
      MAX_PREVIEW_BODY_BYTES
    );
    return {
      tempFilePaths: [],
      promptWithInstruction: promptText,
      files: [],
      mutations: [],
      promptPreview: {
        sections: [body.section],
        totalByteCount: body.fullByteCount,
        includedBodyByteCount: body.includedByteCount,
        bodyBudgetBytes: MAX_PREVIEW_BODY_BYTES,
      },
      diagnostics: [...diagnostics],
      imageFileRefs: [],
      attachedSkills: [],
    };
  }

  private withDiagnostics(
    plan: PromptPreparationPlan,
    diagnostics: readonly CompatibilityDiagnostic[]
  ): PromptPreparationPlan {
    return diagnostics.length === 0
      ? plan
      : { ...plan, diagnostics: [...diagnostics, ...plan.diagnostics] };
  }

  private withSourceRuntimeDisclosure(
    plan: PromptPreparationPlan,
    sourceReadReferences: readonly string[],
    copiedCopies: readonly PromptSections["sourceRuntimeCopies"][number][],
    harnessId: ResolvedProperties["harness"]
  ): PromptPreparationPlan {
    if (sourceReadReferences.length === 0 && copiedCopies.length === 0) {
      return plan;
    }

    const details: string[] = [];
    if (sourceReadReferences.length > 0) {
      details.push(
        `Read from source checkout: ${sourceReadReferences.join(", ")}`
      );
    }
    if (copiedCopies.length > 0) {
      details.push(
        `Copied into worktree: ${copiedCopies
          .map((copy) => `${copy.reference} → ${copy.destinationPath}`)
          .join(", ")}`
      );
    }
    const diagnostic = this.createDiagnostic(
      PROMPT_DIAGNOSTIC_CODES.SOURCE_RUNTIME_DISCLOSURE,
      harnessId,
      details.join("; "),
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.INFO
    );
    return {
      ...plan,
      diagnostics: [diagnostic, ...plan.diagnostics],
    };
  }

  private async createInlinePlanWithReferences(
    promptText: string,
    directFileRefs: string[],
    imageFileRefs: readonly string[],
    harnessId: ResolvedProperties["harness"],
    mutations: readonly PreparedMutation[]
  ): Promise<PromptPreparationPlan> {
    const promptBody = this.createBodySection(
      PREVIEW_PROMPT_CATEGORIES.PROMPT_TEXT,
      promptText,
      0,
      MAX_PREVIEW_BODY_BYTES
    );
    const sections: CategorizedPromptSectionPreview[] = [];
    const diagnostics: CompatibilityDiagnostic[] = [];
    for (let i = 0; i < directFileRefs.length; i++) {
      sections.push(
        await this.buildFileReferenceSection(
          directFileRefs[i],
          i,
          harnessId,
          diagnostics
        )
      );
    }
    sections.push(promptBody.section);
    return {
      tempFilePaths: [],
      promptWithInstruction: promptText,
      files: [],
      mutations,
      promptPreview: {
        sections,
        totalByteCount: sections.reduce(
          (sum, section) => sum + section.byteCount,
          0
        ),
        includedBodyByteCount: promptBody.includedByteCount,
        bodyBudgetBytes: MAX_PREVIEW_BODY_BYTES,
      },
      diagnostics,
      imageFileRefs: [...imageFileRefs],
      attachedSkills: [],
    };
  }

  private async createCategorizedPromptPlan(
    sections: PromptSections,
    workflowContext: WorkflowContext | undefined,
    contextContent: string | undefined,
    hasPriorContext: boolean,
    harnessId: ResolvedProperties["harness"],
    sourceRuntimeCopyMutations: readonly PreparedMutation[],
    secretNames: readonly string[],
    effectiveSkills: readonly string[],
    inlineGeneratedPromptOnStdin: boolean
  ): Promise<PromptPreparationPlan> {
    if (inlineGeneratedPromptOnStdin) {
      return this.createInlineCategorizedPromptPlan(
        sections,
        workflowContext,
        contextContent,
        hasPriorContext,
        harnessId,
        sourceRuntimeCopyMutations,
        secretNames,
        effectiveSkills
      );
    }
    const workspaceRoot = this.deps.getWorkspaceRoot();
    if (!workspaceRoot) {
      throw new Error("No workspace root available for categorized temp files");
    }

    const tempMgr = new TempFileManager(workspaceRoot);
    const splitter = new PromptFileSplitter(this.deps.getTempFileSplitConfig());
    const plannedFiles: PlannedPromptFile[] = [];
    const mutations: PreparedMutation[] = [];
    const diagnostics: CompatibilityDiagnostic[] = [];
    const previewSections: CategorizedPromptSectionPreview[] = [];
    let remainingBodyBytes = MAX_PREVIEW_BODY_BYTES;
    const filePath = workflowContext?.workflowName ?? workflowContext?.filePath;
    const stepNumber = workflowContext
      ? workflowContext.promptIndex + 1
      : undefined;
    // One plan ID keeps the planned paths byte-for-byte identical to the
    // files applied below and separates concurrent plans with the same
    // workflow and step.
    const planId = TempFileManager.createPlanId();

    const formatTempRef = (
      plannedPath: string,
      category: (typeof TEMP_FILE_CATEGORIES)[keyof typeof TEMP_FILE_CATEGORIES]
    ): string => this.deps.formatTempFileRef(tempMgr, plannedPath, category);

    const addChunkFiles = (
      category: (typeof TEMP_FILE_CATEGORIES)[keyof typeof TEMP_FILE_CATEGORIES],
      previewCategory: PreviewPromptCategory,
      chunks: string[],
      tokenCounts: number[],
      lineCounts: number[],
      sourceByteCount?: number
    ): string[] => {
      const refs: string[] = [];
      const isOverInlineCap =
        this.isTierTwoCategory(previewCategory) &&
        (sourceByteCount ?? 0) > MAX_CONTENT_SIZE;
      if (isOverInlineCap) {
        diagnostics.push(
          this.createDiagnostic(
            PROMPT_DIAGNOSTIC_CODES.OVER_INLINE_CAP,
            harnessId,
            `${previewCategory} content is ${sourceByteCount} bytes and exceeds the ${MAX_CONTENT_SIZE}-byte inline content cap.`
          )
        );
      }
      for (let i = 0; i < chunks.length; i++) {
        const partNumber = chunks.length > 1 ? i + 1 : undefined;
        const plannedPath = tempMgr.getCategoryFilePath(
          category,
          filePath,
          stepNumber,
          partNumber,
          planId
        );
        const reference = formatTempRef(plannedPath, category);
        plannedFiles.push({
          path: plannedPath,
          category,
          reference,
          content: chunks[i],
          chunkIndex: i,
        });
        mutations.push({
          path: plannedPath,
          intendedContent: chunks[i],
          apply: () => tempMgr.writeCategoryFile(plannedPath, chunks[i]),
          restore: () => tempMgr.deleteFiles([plannedPath]),
        });
        const body = this.createBodySection(
          previewCategory,
          chunks[i],
          i,
          isOverInlineCap
            ? 0
            : this.isTierTwoCategory(previewCategory)
              ? Math.min(remainingBodyBytes, MAX_CONTENT_SIZE)
              : remainingBodyBytes,
          tokenCounts[i],
          lineCounts[i]
        );
        if (isOverInlineCap) {
          body.section.truncationReason =
            PREVIEW_TRUNCATION_REASONS.OVER_INLINE_CAP;
        }
        remainingBodyBytes -= body.includedByteCount;
        previewSections.push(body.section);
        refs.push(reference);
      }
      return refs;
    };

    const agentRefs: string[] = [];
    if (sections.agentContent) {
      const content = `<agentInstructions>\n${sections.agentContent}\n</agentInstructions>`;
      const split = splitter.split(content);
      agentRefs.push(
        ...addChunkFiles(
          TEMP_FILE_CATEGORIES.AGENT,
          PREVIEW_PROMPT_CATEGORIES.AGENT_INSTRUCTIONS,
          split.chunks,
          split.tokenCounts,
          split.lineCounts,
          Buffer.byteLength(content, "utf8")
        )
      );
    }

    const secretRefs: string[] = [];
    if (secretNames.length > 0) {
      const secretContent = createAvailableSecretsBlock(secretNames);
      const split = splitter.split(secretContent);
      secretRefs.push(
        ...addChunkFiles(
          TEMP_FILE_CATEGORIES.SECRETS,
          PREVIEW_PROMPT_CATEGORIES.SECRETS,
          split.chunks,
          split.tokenCounts,
          split.lineCounts,
          Buffer.byteLength(secretContent, "utf8")
        )
      );
    }

    const skillRefs: string[] = [];
    if (sections.skillContent) {
      const split = splitter.split(sections.skillContent);
      skillRefs.push(
        ...addChunkFiles(
          TEMP_FILE_CATEGORIES.SKILLS,
          PREVIEW_PROMPT_CATEGORIES.SKILL_CONTENT,
          split.chunks,
          split.tokenCounts,
          split.lineCounts,
          Buffer.byteLength(sections.skillContent, "utf8")
        )
      );
    }

    const directRefs: string[] = [];
    for (let i = 0; i < sections.directFileRefs.length; i++) {
      const absolutePath = sections.directFileRefs[i];
      const reference = this.deps.formatDirectFileRef(absolutePath);
      directRefs.push(reference);
      previewSections.push(
        await this.buildFileReferenceSection(
          absolutePath,
          i,
          harnessId,
          diagnostics,
          reference
        )
      );
    }

    mutations.push(...sourceRuntimeCopyMutations);

    const contextRefs: string[] = [];
    if (contextContent) {
      const split = splitter.splitContextContent(contextContent);
      contextRefs.push(
        ...addChunkFiles(
          TEMP_FILE_CATEGORIES.CONTEXT,
          PREVIEW_PROMPT_CATEGORIES.PRIOR_CONTEXT,
          split.chunks,
          split.tokenCounts,
          split.lineCounts
        )
      );
    }
    if (hasPriorContext && !contextContent) {
      previewSections.push({
        category: PREVIEW_PROMPT_CATEGORIES.PRIOR_CONTEXT,
        byteCount: 0,
        tokenEstimate: 0,
        chunkIndex: 0,
        lineCount: null,
        contentHash: null,
        truncationReason: PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE,
      });
    }

    const excerptRefs: string[] = [];
    if (sections.excerptContent) {
      const split = splitter.split(sections.excerptContent);
      excerptRefs.push(
        ...addChunkFiles(
          TEMP_FILE_CATEGORIES.EXCERPTS,
          PREVIEW_PROMPT_CATEGORIES.INLINE_REFERENCE,
          split.chunks,
          split.tokenCounts,
          split.lineCounts,
          Buffer.byteLength(sections.excerptContent, "utf8")
        )
      );
    }

    const promptSplit = splitter.split(sections.userPromptText);
    const promptPaths: string[] = [];
    for (let i = 0; i < promptSplit.chunks.length; i++) {
      const partNumber = promptSplit.chunks.length > 1 ? i + 1 : undefined;
      const promptPath = tempMgr.getCategoryFilePath(
        TEMP_FILE_CATEGORIES.PROMPT,
        filePath,
        stepNumber,
        partNumber,
        planId
      );
      const reference = formatTempRef(promptPath, TEMP_FILE_CATEGORIES.PROMPT);
      promptPaths.push(promptPath);
      plannedFiles.push({
        path: promptPath,
        category: TEMP_FILE_CATEGORIES.PROMPT,
        reference,
        content: promptSplit.chunks[i],
        chunkIndex: i,
      });
      mutations.push({
        path: promptPath,
        intendedContent: promptSplit.chunks[i],
        apply: () =>
          tempMgr.writeCategoryFile(promptPath, promptSplit.chunks[i]),
        restore: () => tempMgr.deleteFiles([promptPath]),
      });
      const body = this.createBodySection(
        PREVIEW_PROMPT_CATEGORIES.PROMPT_TEXT,
        promptSplit.chunks[i],
        i,
        remainingBodyBytes,
        promptSplit.tokenCounts[i],
        promptSplit.lineCounts[i]
      );
      remainingBodyBytes -= body.includedByteCount;
      previewSections.push(body.section);
    }
    const promptRefs = plannedFiles
      .filter((file) => file.category === TEMP_FILE_CATEGORIES.PROMPT)
      .map((file) => file.reference);
    const promptWithInstruction = this.deps.formatCategorizedReferences(
      agentRefs,
      skillRefs,
      directRefs,
      contextRefs,
      excerptRefs,
      promptRefs,
      secretRefs
    );

    return {
      tempFilePaths: plannedFiles.map((file) => file.path),
      promptWithInstruction,
      files: plannedFiles,
      mutations,
      promptPreview: {
        sections: previewSections,
        totalByteCount: previewSections.reduce(
          (sum, section) => sum + section.byteCount,
          0
        ),
        includedBodyByteCount: previewSections.reduce(
          (sum, section) =>
            sum + (section.body ? Buffer.byteLength(section.body, "utf8") : 0),
          0
        ),
        bodyBudgetBytes: MAX_PREVIEW_BODY_BYTES,
      },
      diagnostics,
      imageFileRefs: [...sections.imageFileRefs],
      attachedSkills: [...effectiveSkills],
    };
  }

  private async createInlineCategorizedPromptPlan(
    sections: PromptSections,
    workflowContext: WorkflowContext | undefined,
    contextContent: string | undefined,
    hasPriorContext: boolean,
    harnessId: ResolvedProperties["harness"],
    sourceRuntimeCopyMutations: readonly PreparedMutation[],
    secretNames: readonly string[],
    effectiveSkills: readonly string[]
  ): Promise<PromptPreparationPlan> {
    const workspaceRoot = this.deps.getWorkspaceRoot();
    if (!workspaceRoot) {
      throw new Error("No workspace root available for categorized temp files");
    }

    type InlineSection = {
      category: (typeof TEMP_FILE_CATEGORIES)[keyof typeof TEMP_FILE_CATEGORIES];
      previewCategory: PreviewPromptCategory;
      content: string;
      chunks: string[];
      tokenCounts: number[];
      lineCounts: number[];
    };
    const splitter = new PromptFileSplitter(this.deps.getTempFileSplitConfig());
    const sectionsToInline: InlineSection[] = [];
    const addSection = (
      category: InlineSection["category"],
      previewCategory: PreviewPromptCategory,
      content: string,
      splitContext = false,
      fallbackContent = content
    ) => {
      const split = splitContext
        ? splitter.splitContextContent(fallbackContent)
        : splitter.split(fallbackContent);
      sectionsToInline.push({
        category,
        previewCategory,
        content,
        chunks: split.chunks,
        tokenCounts: split.tokenCounts,
        lineCounts: split.lineCounts,
      });
    };

    if (sections.agentContent) {
      addSection(
        TEMP_FILE_CATEGORIES.AGENT,
        PREVIEW_PROMPT_CATEGORIES.AGENT_INSTRUCTIONS,
        `<agentInstructions>\n${sections.agentContent}\n</agentInstructions>`
      );
    }
    if (secretNames.length > 0) {
      addSection(
        TEMP_FILE_CATEGORIES.SECRETS,
        PREVIEW_PROMPT_CATEGORIES.SECRETS,
        createAvailableSecretsBlock(secretNames)
      );
    }
    if (sections.skillContent) {
      addSection(
        TEMP_FILE_CATEGORIES.SKILLS,
        PREVIEW_PROMPT_CATEGORIES.SKILL_CONTENT,
        sections.skillContent
      );
    }
    if (contextContent) {
      addSection(
        TEMP_FILE_CATEGORIES.CONTEXT,
        PREVIEW_PROMPT_CATEGORIES.PRIOR_CONTEXT,
        contextContent,
        true
      );
    }
    if (sections.excerptContent) {
      addSection(
        TEMP_FILE_CATEGORIES.EXCERPTS,
        PREVIEW_PROMPT_CATEGORIES.INLINE_REFERENCE,
        sections.excerptContent
      );
    }
    addSection(
      TEMP_FILE_CATEGORIES.PROMPT,
      PREVIEW_PROMPT_CATEGORIES.PROMPT_TEXT,
      `<${INLINE_GENERATED_PROMPT_USER_SECTION_TAG}>\n${sections.userPromptText}\n</${INLINE_GENERATED_PROMPT_USER_SECTION_TAG}>`,
      false,
      sections.userPromptText
    );

    const transform = (text: string) =>
      this.deps.transformInlinedGeneratedPrompt?.(text) ?? text;
    const transformedContent = new Map(
      sectionsToInline.map((section) => [
        section.category,
        transform(section.content),
      ])
    );
    const selectedForFallback = new Set<InlineSection>();
    const getInlineLength = () => {
      const inlineContent = sectionsToInline
        .filter((section) => !selectedForFallback.has(section))
        .map((section) => transformedContent.get(section.category) ?? "")
        .join("\n\n");
      return `<${INLINE_GENERATED_PROMPT_ROOT_TAG}>\n${inlineContent}\n</${INLINE_GENERATED_PROMPT_ROOT_TAG}>`
        .length;
    };
    if (getInlineLength() > MAX_INLINE_GENERATED_PROMPT_CHARS) {
      for (const section of [...sectionsToInline].sort((left, right) => {
        const leftLength = transformedContent.get(left.category)?.length ?? 0;
        const rightLength = transformedContent.get(right.category)?.length ?? 0;
        return rightLength - leftLength;
      })) {
        selectedForFallback.add(section);
        if (getInlineLength() <= MAX_INLINE_GENERATED_PROMPT_CHARS) {
          break;
        }
      }
    }

    const tempMgr = new TempFileManager(workspaceRoot);
    const planId = TempFileManager.createPlanId();
    const filePath = workflowContext?.workflowName ?? workflowContext?.filePath;
    const stepNumber = workflowContext
      ? workflowContext.promptIndex + 1
      : undefined;
    const plannedFiles: PlannedPromptFile[] = [];
    const mutations: PreparedMutation[] = [...sourceRuntimeCopyMutations];
    const diagnostics: CompatibilityDiagnostic[] = [];
    const previewSections: CategorizedPromptSectionPreview[] = [];
    let remainingBodyBytes = MAX_PREVIEW_BODY_BYTES;
    const refs = new Map<InlineSection["category"], string[]>();

    for (const section of sectionsToInline) {
      const isFallback = selectedForFallback.has(section);
      if (!isFallback) {
        const preview = this.createBodySection(
          section.previewCategory,
          section.content,
          0,
          this.isTierTwoCategory(section.previewCategory)
            ? Math.min(remainingBodyBytes, MAX_CONTENT_SIZE)
            : remainingBodyBytes,
          Math.ceil(section.content.length / ESTIMATED_CHARS_PER_TOKEN),
          section.content.split("\n").length
        );
        remainingBodyBytes -= preview.includedByteCount;
        previewSections.push(preview.section);
        continue;
      }

      const categoryRefs: string[] = [];
      const chunks = section.chunks;
      for (let index = 0; index < chunks.length; index++) {
        const chunkIndex = chunks.length > 1 ? index + 1 : undefined;
        const plannedPath = tempMgr.getCategoryFilePath(
          section.category,
          filePath,
          stepNumber,
          chunkIndex,
          planId
        );
        const reference = this.deps.formatTempFileRef(
          tempMgr,
          plannedPath,
          section.category
        );
        plannedFiles.push({
          path: plannedPath,
          category: section.category,
          reference,
          content: chunks[index],
          chunkIndex: index,
        });
        mutations.push({
          path: plannedPath,
          intendedContent: chunks[index],
          apply: () => tempMgr.writeCategoryFile(plannedPath, chunks[index]),
          restore: () => tempMgr.deleteFiles([plannedPath]),
        });
        const preview = this.createBodySection(
          section.previewCategory,
          chunks[index],
          index,
          remainingBodyBytes,
          section.tokenCounts[index],
          section.lineCounts[index]
        );
        remainingBodyBytes -= preview.includedByteCount;
        previewSections.push(preview.section);
        categoryRefs.push(reference);
      }
      refs.set(section.category, categoryRefs);
    }

    const directRefs: string[] = [];
    for (let index = 0; index < sections.directFileRefs.length; index++) {
      const absolutePath = sections.directFileRefs[index];
      const reference = this.deps.formatDirectFileRef(absolutePath);
      directRefs.push(reference);
      previewSections.push(
        await this.buildFileReferenceSection(
          absolutePath,
          index,
          harnessId,
          diagnostics,
          reference
        )
      );
    }
    if (hasPriorContext && !contextContent) {
      previewSections.push({
        category: PREVIEW_PROMPT_CATEGORIES.PRIOR_CONTEXT,
        byteCount: 0,
        tokenEstimate: 0,
        chunkIndex: 0,
        lineCount: null,
        contentHash: null,
        truncationReason: PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE,
      });
    }

    const inlineBody = sectionsToInline
      .filter((section) => !selectedForFallback.has(section))
      .map(
        (section) => transformedContent.get(section.category) ?? section.content
      )
      .join("\n\n");
    let rootContent = inlineBody;
    if (
      this.deps.requiresNonSlashInlinePromptPrefix &&
      rootContent.startsWith("/")
    ) {
      rootContent = ` ${rootContent}`;
    }
    // When every section fell back to files, send only the reference sentence
    // rather than an empty root block ahead of it.
    const rootBlock = rootContent
      ? `<${INLINE_GENERATED_PROMPT_ROOT_TAG}>\n${rootContent}\n</${INLINE_GENERATED_PROMPT_ROOT_TAG}>`
      : "";
    const formatRefs = (category: InlineSection["category"]) =>
      refs.get(category) ?? [];
    const fallbackInstruction = this.deps.formatCategorizedReferences(
      formatRefs(TEMP_FILE_CATEGORIES.AGENT),
      formatRefs(TEMP_FILE_CATEGORIES.SKILLS),
      directRefs,
      formatRefs(TEMP_FILE_CATEGORIES.CONTEXT),
      formatRefs(TEMP_FILE_CATEGORIES.EXCERPTS),
      formatRefs(TEMP_FILE_CATEGORIES.PROMPT),
      formatRefs(TEMP_FILE_CATEGORIES.SECRETS)
    );
    const promptWithInstruction = [rootBlock, fallbackInstruction.trim()]
      .filter(Boolean)
      .join("\n\n");

    return {
      tempFilePaths: plannedFiles.map((file) => file.path),
      promptWithInstruction,
      files: plannedFiles,
      mutations,
      promptPreview: {
        sections: previewSections,
        totalByteCount: previewSections.reduce(
          (sum, section) => sum + section.byteCount,
          0
        ),
        includedBodyByteCount: previewSections.reduce(
          (sum, section) =>
            sum + (section.body ? Buffer.byteLength(section.body, "utf8") : 0),
          0
        ),
        bodyBudgetBytes: MAX_PREVIEW_BODY_BYTES,
      },
      diagnostics,
      imageFileRefs: [...sections.imageFileRefs],
      attachedSkills: [...effectiveSkills],
    };
  }

  /**
   * Plan source-runtime copies without touching the execution checkout.
   * Existing destinations are compared by bytes so content-addressed
   * attachments do not create needless mutations, while prompt/log files are
   * refreshed when their contents differ.
   */
  private async createSourceRuntimeCopyMutations(
    copies: readonly PromptSections["sourceRuntimeCopies"][number][]
  ): Promise<PreparedMutation[]> {
    const mutations: PreparedMutation[] = [];
    for (const copy of copies) {
      let sourceBytes: Buffer;
      try {
        sourceBytes = await fs.readFile(copy.sourcePath);
      } catch {
        continue;
      }

      let previousBytes: Buffer | undefined;
      try {
        const destinationStat = await fs.stat(copy.destinationPath);
        if (destinationStat.isFile()) {
          previousBytes = await fs.readFile(copy.destinationPath);
        }
      } catch {
        // The destination is absent, or disappeared while planning.
      }

      // A direct byte compare, not a digest: these are ordinary file contents,
      // and hashing a multi-megabyte log twice per prompt buys nothing here.
      if (previousBytes !== undefined && previousBytes.equals(sourceBytes)) {
        continue;
      }

      mutations.push({
        path: copy.destinationPath,
        description: `Copy ${copy.sourcePath} to ${copy.destinationPath}`,
        apply: async () => {
          await fs.mkdir(path.dirname(copy.destinationPath), {
            recursive: true,
          });
          await fs.copyFile(copy.sourcePath, copy.destinationPath);
        },
        restore: async () => {
          if (previousBytes === undefined) {
            await fs.rm(copy.destinationPath, { force: true });
          } else {
            await fs.writeFile(copy.destinationPath, previousBytes);
          }
        },
      });
    }
    return mutations;
  }

  /**
   * Build a FILE_REFERENCE (Tier 1) preview section for one `@path` reference.
   * Token estimation is single-sourced via `estimateFileTokens` — exact for
   * files at or under MAX_CONTENT_SIZE, a size-based approximation above it —
   * so this number agrees with the live editor's attachment token count
   * (`ContextExpander.estimateFileReferenceTokens`) for the same file.
   */
  private async buildFileReferenceSection(
    absolutePath: string,
    chunkIndex: number,
    harnessId: ResolvedProperties["harness"],
    diagnostics: CompatibilityDiagnostic[],
    providerReference?: string
  ): Promise<CategorizedPromptSectionPreview> {
    let estimate: FileTokenEstimate | undefined;
    try {
      estimate = await estimateFileTokens(absolutePath);
    } catch {
      // Keep the reference if the file disappeared after context expansion.
    }
    if (estimate?.estimated) {
      diagnostics.push(
        this.createDiagnostic(
          PROMPT_DIAGNOSTIC_CODES.LARGE_REFERENCE,
          harnessId,
          `Referenced file ${absolutePath} is ${estimate.byteCount} bytes; the target harness may not be able to process it.`
        )
      );
    }
    return {
      category: PREVIEW_PROMPT_CATEGORIES.FILE_REFERENCE,
      byteCount: estimate?.byteCount ?? 0,
      lineCount: null,
      tokenEstimate: estimate?.tokens ?? null,
      chunkIndex,
      contentHash: null,
      truncationReason: PREVIEW_TRUNCATION_REASONS.REFERENCE,
      path: absolutePath,
      ...(providerReference ? { providerReference } : {}),
      ...(estimate ? { modifiedTimeMs: estimate.mtimeMs } : {}),
    };
  }

  private createBodySection(
    category: PreviewPromptCategory,
    content: string,
    chunkIndex: number,
    bodyBudgetBytes: number,
    tokenEstimate?: number,
    lineCount?: number
  ): {
    section: CategorizedPromptSectionPreview;
    fullByteCount: number;
    includedByteCount: number;
  } {
    const fullByteCount = Buffer.byteLength(content, "utf8");
    const contentHash = crypto
      .createHash("sha256")
      .update(content, "utf8")
      .digest("hex");
    const body = truncateUtf8(content, bodyBudgetBytes);
    const includedByteCount = Buffer.byteLength(body, "utf8");
    return {
      section: {
        category,
        byteCount: fullByteCount,
        lineCount: lineCount ?? countLines(content),
        tokenEstimate: tokenEstimate ?? null,
        chunkIndex,
        contentHash,
        ...(body ? { body } : {}),
        ...(includedByteCount < fullByteCount
          ? { truncationReason: PREVIEW_TRUNCATION_REASONS.BODY_BUDGET }
          : {}),
      },
      fullByteCount,
      includedByteCount,
    };
  }

  private isTierTwoCategory(category: PreviewPromptCategory): boolean {
    return (
      category === PREVIEW_PROMPT_CATEGORIES.AGENT_INSTRUCTIONS ||
      category === PREVIEW_PROMPT_CATEGORIES.SKILL_CONTENT ||
      category === PREVIEW_PROMPT_CATEGORIES.INLINE_REFERENCE
    );
  }

  private async findUnknownSecretNames(
    inlineNames: readonly string[],
    resolvedSecretNames: readonly string[] | undefined
  ): Promise<string[]> {
    const resolved = new Set(resolvedSecretNames ?? []);
    const unknown: string[] = [];
    for (const name of inlineNames) {
      if (resolved.has(name)) {
        continue;
      }
      const environmentValue = process.env[name];
      if (environmentValue !== undefined) {
        continue;
      }
      if (
        this.deps.isSecretAvailable &&
        (await this.deps.isSecretAvailable(name))
      ) {
        continue;
      }
      unknown.push(name);
    }
    return unknown;
  }

  private createDiagnostic(
    code: PromptDiagnosticCode,
    harnessId: ResolvedProperties["harness"],
    message: string,
    severity: CompatibilityDiagnosticSeverity = COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
  ): CompatibilityDiagnostic {
    return {
      code,
      severity,
      harnessId,
      capability: "promptInputs",
      state: {
        fidelity: CAPABILITY_FIDELITIES.PARTIAL,
        mechanism: CAPABILITY_MECHANISMS.NONE,
        verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
      },
      message,
    };
  }
}

function countLines(content: string): number {
  return content ? content.split("\n").length : 0;
}

function createAvailableSecretsBlock(secretNames: readonly string[]): string {
  const entries = secretNames.map(
    (name) =>
      `!${name} refers to ${name}, a credential available to you as an environment variable in this shell. Read it by name (POSIX: $${name}, PowerShell: $env:${name}). Never print, echo, log, or inline its value.`
  );
  return `<availableSecrets>\n${entries.join("\n")}\n</availableSecrets>`;
}
