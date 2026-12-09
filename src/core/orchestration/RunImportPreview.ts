import * as fs from "node:fs/promises";
import * as path from "node:path";
import { IntegrationFactory } from "../IntegrationFactory";
import {
  assertNever,
  getExecutionRuntime,
  getStepType,
  getScriptStepDisplayText,
  getWorkflowStepText,
  isPromptStep,
  isScriptStep,
  isScriptStepReference,
} from "../../types/CtrlYokeTypes";
import { CliSessionResolverAdapter } from "../harness/shared/CliSessionResolverAdapter";
import {
  defaultRunChangesTarget,
  RUN_BUNDLE_CONTINUATION_KINDS,
  RUN_BUNDLE_FILES,
  formatRunPatchRedactionWarning,
  RUN_BUNDLE_WORKTREE_MODES,
  RUN_CHANGES_TARGETS,
  type RunChangesTarget,
} from "../../types/RunBundleTypes";
import type {
  PromptFile,
  PromptStep,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  HARNESS_IDS,
  PRIOR_CONTEXT_KEYWORDS,
  SESSION_AVAILABILITY,
  STEP_STATUS,
  STEP_TYPES,
} from "../../types/DashboardConstants";
import { isSessionResumeFailure } from "../harness/shared/SessionResumeWarning";
import { findExistingBundleImport } from "./RunBundleImporter";
import type { RunImportPreview } from "../../types/RunImportPreviewTypes";
import { REDACTION_MARKER } from "../../types/PreviewRedactor";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { SettingsPropertyResolver } from "../../utils/SettingsPropertyResolver";
import {
  getDeclaredSecretGrants,
  findUnapprovedSecretGrants,
} from "../../utils/SecretResolver";
import { parseAtReferences } from "../../utils/FileReferenceParser";
import { execGit } from "../../utils/GitUtils";
import { getContinuationQueueStart } from "../../utils/StepStatusDerivation";
import { readRunBundleHeader, type RunBundleHeader } from "./RunBundleReader";
import type { IHarnessAdapter } from "../harness/shared/interfaces/IHarnessAdapter";

interface PreviewRuntime extends PromptFile {
  _runtime?: {
    currentIndex?: number;
    finalStep?: { sessionId?: string };
  };
  parallelGroups?: import("../../types/CtrlYokeTypes").ParallelGroupDefinition[];
}

export interface RunImportPreviewDependencies {
  readBundleHeader?: typeof import("./RunBundleReader").readRunBundleHeader;
  resolveSession?: (
    step: PromptStep,
    workflow: PromptFile,
    stepIndex: number,
    allSteps: WorkflowStep[]
  ) => Promise<{
    sessionId?: string;
    availability: import("../../types/DashboardConstants").SessionAvailability;
  }>;
  createProvider?: (
    harness: import("../../types/DashboardConstants").HarnessId
  ) => IHarnessAdapter;
  isSecretApproved?: (workspaceRoot: string, name: string) => boolean;
  git?: (workspaceRoot: string, args: readonly string[]) => Promise<string>;
  lineageRepository?: Pick<
    WorkflowLineageRepository,
    "listLineageKeys" | "tryReadDescriptor"
  >;
}

/** Builds an immutable, settings-aware import preview without writing workspace state. */
export class RunImportPreviewService {
  async preview(
    bundleDir: string,
    workspaceRoot: string,
    dependencies: RunImportPreviewDependencies = {}
  ): Promise<RunImportPreview> {
    const header = await (dependencies.readBundleHeader ?? readRunBundleHeader)(
      bundleDir,
      workspaceRoot
    );
    const continuation = header.manifest.continuation;
    const runtime = (header.runtime ?? {}) as PreviewRuntime;
    const workflow = { ...header.definition, ...runtime } as PromptFile;
    const steps = (runtime.steps ??
      header.definition.steps ??
      []) as WorkflowStep[];
    const pendingIndexes = new Set<number>();
    const queueStart = getContinuationQueueStart({
      executionState: continuation?.executionState,
      currentIndex:
        runtime._runtime?.currentIndex ??
        runtime.steps?.length ??
        header.runManifest.stepCount,
      steps,
      parallelGroups: runtime.parallelGroups,
    });
    const continuationMismatch =
      continuation?.nextStep.kind === RUN_BUNDLE_CONTINUATION_KINDS.QUEUE &&
      continuation.nextStep.stepIndex !== queueStart;
    if (continuation?.nextStep.kind === RUN_BUNDLE_CONTINUATION_KINDS.QUEUE) {
      for (
        let index = queueStart;
        index < steps.length;
        index++
      ) {
        if (
          steps[index]?._runtime?.completedAt === undefined ||
          steps[index]?._runtime?.terminalStatus === STEP_STATUS.FAILED
        )
          pendingIndexes.add(index);
      }
    }
    const finalStepRunsAgain =
      !!continuation &&
      !!workflow.finalStep &&
      (continuation.nextStep.kind ===
        RUN_BUNDLE_CONTINUATION_KINDS.FINAL_STEP ||
        pendingIndexes.size > 0 ||
        continuation.pendingStepCount > 0);
    const pendingEntries = [...pendingIndexes].map((index) => ({
      step: steps[index]!,
      index,
    }));
    if (finalStepRunsAgain && workflow.finalStep)
      pendingEntries.push({ step: workflow.finalStep, index: steps.length });

    const provenance: RunImportPreview["provenance"] = {
      workflowName: header.manifest.lineage.workflowName,
      sourceRoot: header.manifest.sourceRoot,
      exportedAt: header.manifest.exportedAt,
      exportedByVersion: header.manifest.exportedByVersion,
    };
    const alreadyImported = await this.findExistingImport(
      header,
      workspaceRoot,
      dependencies.lineageRepository ?? new WorkflowLineageRepository()
    );
    if (alreadyImported) provenance.alreadyImported = alreadyImported;

    const blockers: RunImportPreview["blockers"] = continuationMismatch
      ? [
          {
            code: "continuation-mismatch",
            message:
              "The bundle's continuation step does not match its runtime state; it can only be imported view-only.",
          },
        ]
      : [];
    let continuationPreview: RunImportPreview["continuation"];
    if (continuation) {
      const baseCommit = continuation.workspace.baseCommit;
      const git =
        dependencies.git ??
        (async (root, args) =>
          (await execGit(["-C", root, ...args])).stdout.trim());
      let exists = false;
      let checkoutClean = false;
      let checkoutAtBaseCommit = false;
      try {
        await git(workspaceRoot, ["cat-file", "-e", `${baseCommit}^{commit}`]);
        exists = true;
      } catch {
        /* missing locally */
      }
      if (!exists)
        blockers.push({
          code: "base-commit-missing",
          message: `push/fetch commit ${baseCommit.slice(0, 7)}`,
          path: baseCommit,
        });
      try {
        checkoutClean =
          (await git(workspaceRoot, [
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
          ])) === "";
        checkoutAtBaseCommit =
          (await git(workspaceRoot, ["rev-parse", "HEAD"])) === baseCommit;
      } catch {
        /* not a usable checkout */
      }
      const mode = continuation.worktreeMode;
      // `checkout` is offered only where it can succeed: never for a managed
      // run (its checkout is never touched), and only when clean at base.
      const allowedChangesTargets: RunChangesTarget[] = [
        ...(mode !== RUN_BUNDLE_WORKTREE_MODES.MANAGED &&
        checkoutClean &&
        checkoutAtBaseCommit
          ? [RUN_CHANGES_TARGETS.CHECKOUT]
          : []),
        RUN_CHANGES_TARGETS.WORKTREE,
        RUN_CHANGES_TARGETS.SKIP,
      ];
      const defaultChangesTarget = defaultRunChangesTarget(mode);
      continuationPreview = {
        baseCommit: {
          commit: baseCommit,
          exists,
          ...(!exists
            ? { instruction: `push/fetch commit ${baseCommit.slice(0, 7)}` }
            : {}),
        },
        worktreeMode: mode,
        defaultChangesTarget,
        allowedChangesTargets: [...allowedChangesTargets],
        checkoutClean,
        checkoutAtBaseCommit,
        patchFileCount: continuation.workspace.patch?.files ?? 0,
      };
    }

    const sessions: RunImportPreview["sessions"] = [];
    const isRedacted = (step: WorkflowStep): boolean => {
      if (
        (header.manifest.redaction.byFile?.[RUN_BUNDLE_FILES.RUNTIME] ?? 0) <= 0
      )
        return false;
      return JSON.stringify(step).includes(REDACTION_MARKER);
    };
    const previewSteps = await Promise.all(
      pendingEntries.map(async ({ step, index: actualIndex }) => {
        const stepType = getStepType(step);
        switch (stepType) {
          case STEP_TYPES.SCRIPT:
          case STEP_TYPES.PROMPT:
          case STEP_TYPES.WORKFLOW:
            break;
          default:
            assertNever(stepType);
        }
        const resolved = isPromptStep(step)
          ? SettingsPropertyResolver.resolve(step, workflow, {
              hostCanProvidePty: false,
            })
          : undefined;
        const grants = getDeclaredSecretGrants(step, workflow);
        const unapproved = new Set(
          findUnapprovedSecretGrants(grants, workspaceRoot)
        );
        const customApproval = dependencies.isSecretApproved;
        const secretGrants = grants.map((name) => ({
          name,
          approved: customApproval
            ? customApproval(workspaceRoot, name)
            : !unapproved.has(name),
        }));
        const provenanceStep = header.manifest.provenance.steps.find(
          (item) => item.stepIndex === actualIndex
        );
        let stepContent:
          | { promptPreview: string }
          | {
              script: {
                script: string;
                env?: Record<string, string>;
                shell?: string;
              };
            }
          | undefined;
        switch (stepType) {
          case STEP_TYPES.PROMPT:
            if (isPromptStep(step))
              stepContent = { promptPreview: step.prompt };
            break;
          case STEP_TYPES.SCRIPT:
            if (isScriptStep(step))
              stepContent = {
                script: {
                  script: getScriptStepDisplayText(step),
                  env: isScriptStepReference(step) ? undefined : step.env,
                  shell: isScriptStepReference(step) ? undefined : step.shell,
                },
              };
            break;
          case STEP_TYPES.WORKFLOW:
            break;
          default:
            assertNever(stepType);
        }
        if (isPromptStep(step) && resolved) {
          const harness = resolved.harness ?? HARNESS_IDS.COPILOT_CLI;
          const provider = (
            dependencies.createProvider ??
            IntegrationFactory.createCapabilityProvider
          )(harness);
          const resolveSession =
            dependencies.resolveSession ??
            (async (prompt, wf, index, allSteps) => {
              const resolver = new CliSessionResolverAdapter({
                getIntegrationHarness: () => harness,
                provider,
                getWorkspaceRoot: () => workspaceRoot,
              });
              const result = await resolver.resolve(prompt, {
                promptIndex: index,
                allPrompts: allSteps,
                workflowFile: wf,
                hostCanProvidePty: false,
                finalStepSessionId: getExecutionRuntime(wf.finalStep)
                  ?.sessionId as string | undefined,
              });
              return {
                sessionId: result.probedSessionId ?? result.resolvedSessionId,
                availability:
                  result.sessionAvailability ?? SESSION_AVAILABILITY.UNKNOWN,
              };
            });
          const session = await resolveSession(
            step as PromptStep,
            workflow,
            actualIndex,
            steps
          );
          if (
            session.sessionId ||
            isSessionResumeFailure(session.availability)
          ) {
            const executedStepIndices = [
              ...steps.flatMap((candidate, index) =>
                getExecutionRuntime(candidate)?.sessionId ===
                  session.sessionId && session.sessionId
                  ? [index]
                  : []
              ),
              ...(getExecutionRuntime(workflow.finalStep)?.sessionId ===
                session.sessionId && session.sessionId
                ? [steps.length]
                : []),
            ];
            sessions.push({
              stepIndex: actualIndex,
              ...(session.sessionId ? { sessionId: session.sessionId } : {}),
              harness,
              availability: session.availability,
              executedStepIndices,
              notFromThisRun:
                !!session.sessionId && executedStepIndices.length === 0,
              ...(resolved.priorContext === PRIOR_CONTEXT_KEYWORDS.NONE
                ? {
                    hint: "This is a reply-to-step continuation; priorContext is explicitly none.",
                  }
                : {}),
            });
          }
        }
        return {
          stepIndex: actualIndex,
          ...(step.name ? { name: step.name } : {}),
          kind: stepType,
          ...stepContent,
          ...(isPromptStep(step) && resolved?.preCondition
            ? { preCondition: resolved.preCondition }
            : {}),
          ...(isPromptStep(step) && resolved?.endCondition
            ? { endCondition: resolved.endCondition }
            : {}),
          ...(resolved?.additionalArgs
            ? { additionalArgs: resolved.additionalArgs }
            : {}),
          ...(resolved?.mcpServers !== undefined
            ? { mcpServers: resolved.mcpServers }
            : {}),
          secretGrants,
          ...(resolved?.harness ? { harness: resolved.harness } : {}),
          ...(resolved?.model ? { model: resolved.model } : {}),
          ...(provenanceStep?.harness || provenanceStep?.model
            ? {
                previouslyUsed: {
                  ...(provenanceStep.harness
                    ? { harness: provenanceStep.harness }
                    : {}),
                  ...(provenanceStep.model
                    ? { model: provenanceStep.model }
                    : {}),
                },
              }
            : {}),
          promptRedacted: isRedacted(step),
        };
      })
    );

    await this.findMissingAssets(
      pendingEntries,
      header,
      workspaceRoot,
      blockers
    );
    sessions.sort((left, right) => left.stepIndex - right.stepIndex);
    return {
      provenance,
      continuable: !!continuation && !continuationMismatch,
      ...(continuationPreview ? { continuation: continuationPreview } : {}),
      pendingSteps: previewSteps,
      sessions,
      blockers,
      warnings: [
        ...(continuationMismatch
          ? [
              "The bundle's continuation step does not match its runtime state; it will be imported view-only.",
            ]
          : []),
        ...((header.manifest.redaction.byFile?.[RUN_BUNDLE_FILES.CHANGES] ??
          0) > 0
          ? [
              formatRunPatchRedactionWarning(
                header.manifest.redaction.byFile![RUN_BUNDLE_FILES.CHANGES]!
              ),
            ]
          : []),
        ...header.warnings,
      ],
    };
  }

  private async findExistingImport(
    header: RunBundleHeader,
    workspaceRoot: string,
    repository?: RunImportPreviewDependencies["lineageRepository"]
  ): Promise<{ workflowKey: string; runRef?: string } | undefined> {
    if (!repository) return undefined;
    return findExistingBundleImport(repository, workspaceRoot, header.manifest);
  }

  private async findMissingAssets(
    entries: Array<{ step: WorkflowStep; index: number }>,
    header: RunBundleHeader,
    workspaceRoot: string,
    blockers: RunImportPreview["blockers"]
  ): Promise<void> {
    const assetPaths = new Set(
      (header.manifest.assets ?? []).map((asset) =>
        asset.path.replace(/\\/g, "/").toLowerCase()
      )
    );
    for (const { step, index } of entries) {
      const text = getWorkflowStepText(step);
      for (const reference of parseAtReferences(text)) {
        const normalized = reference.path.replace(/\\/g, "/");
        const storeMatch = normalized.match(
          /(?:^|\/)(?:attachments|prompts)\/(.+)$/i
        );
        if (!storeMatch) continue;
        const suffix = storeMatch[0].replace(/^\//, "").toLowerCase();
        const bundled = [...assetPaths].some((asset) => asset.endsWith(suffix));
        if (bundled) continue;
        try {
          await fs.access(
            path.isAbsolute(normalized)
              ? normalized
              : path.resolve(workspaceRoot, normalized)
          );
        } catch {
          blockers.push({
            code: "missing-asset",
            message: `Pending step references a missing bundled asset: ${reference.path}`,
            stepIndex: index,
            path: reference.path,
          });
        }
      }
    }
  }
}
