import type { WorkflowStep, CliOutput } from "@store/workflowStore";
import { useSettingsStore } from "@store/settingsStore";
import { buildAttemptTokenTooltipLines } from "@root/utils/TokenFormatting";
import { resolveEffectiveContextWindow } from "@utils/tokenUtils";
import {
  getExecutionRuntime,
  isPromptStep,
  isScriptStep,
  type PriorContext,
} from "@root/types/CtrlYokeTypes";
import { formatPriorContextLabel } from "@utils/priorContext";
import {
  PRIOR_CONTEXT_DETAILS,
  isHarnessId,
  resolveSandboxRequest,
  sandboxModeApplies,
  sandboxValueLabel,
  REASONING_EFFORT_UI_LABELS,
  reasoningEffortLabel,
} from "@root/types/DashboardConstants";
import { formatClockDuration } from "./time";
import { getStepKindLabel } from "./status";

/** Runtime metadata carried on a step (`step._runtime`), used before a full CliOutput exists. */
export interface StepRuntimeMetaSnapshot {
  sessionId?: string;
  harness?: string;
  elapsed?: number;
  contextWindowUsed?: number;
  contextWindowSize?: number;
}

export interface StepSessionDetails {
  sessionId?: string;
  harness?: string;
  model?: string;
}

/** Resolve the concrete session and the harness that owns that session. */
export function getStepSessionDetails(
  step: WorkflowStep,
  latestOutput: CliOutput | null | undefined,
  runtimeMeta: StepRuntimeMetaSnapshot | null | undefined
): StepSessionDetails {
  const outputSessionId = latestOutput?.structured?.metadata?.sessionId;
  if (typeof outputSessionId === "string" && outputSessionId.length > 0) {
    return {
      sessionId: outputSessionId,
      harness: latestOutput?.structured?.metadata?.harness,
      model: latestOutput?.structured?.metadata?.model,
    };
  }

  const executionRuntime = getExecutionRuntime(step);
  const runtimeSessionId = runtimeMeta?.sessionId;
  if (typeof runtimeSessionId === "string" && runtimeSessionId.length > 0) {
    return {
      sessionId: runtimeSessionId,
      harness: runtimeMeta?.harness ?? executionRuntime?.harness,
    };
  }

  const stepSessionId = executionRuntime?.sessionId;
  if (typeof stepSessionId === "string" && stepSessionId.length > 0) {
    return { sessionId: stepSessionId, harness: executionRuntime?.harness };
  }

  return {};
}

/** Resolve the concrete session this step used, preferring its latest output. */
export function getStepSessionId(
  step: WorkflowStep,
  latestOutput: CliOutput | null | undefined,
  runtimeMeta: StepRuntimeMetaSnapshot | null | undefined
): string | undefined {
  return getStepSessionDetails(step, latestOutput, runtimeMeta).sessionId;
}

export interface StepMetadataClipboardInput {
  step: WorkflowStep;
  /** 1-based display position, used only for the header line (ignored when `isFinalStep`). */
  slotNumber?: number;
  /** True for the workflow's final step, which has no queue position. */
  isFinalStep?: boolean;
  latestOutput?: CliOutput | null;
  runtimeMeta?: StepRuntimeMetaSnapshot;
  /** True while this step is executing, so live telemetry takes precedence. */
  isCurrent?: boolean;
  /** Live context-window telemetry while this step is the one currently running. */
  liveContextWindow?: { used: number; size: number };
}

function fmtBool(v: unknown): string {
  return v ? "true" : "false";
}

function fmtString(v: unknown): string {
  return typeof v === "string" && v.length > 0 ? v : "(none)";
}

function fmtStringArray(v: unknown): string {
  return Array.isArray(v) && v.length > 0 ? v.join(", ") : "(none)";
}

function fmtMcpServers(v: unknown): string {
  if (!Array.isArray(v) || v.length === 0) return "(none)";
  return v
    .map((s) =>
      typeof s === "string" ? s : ((s as { id?: string })?.id ?? "custom")
    )
    .join(", ");
}

function fmtHooks(v: unknown): string {
  if (!Array.isArray(v) || v.length === 0) return "(none)";
  return `${v.length} hook${v.length === 1 ? "" : "s"}`;
}

function fmtToolPermissions(v: unknown): string {
  const tp = v as
    | { mode?: string; allowedTools?: string[]; deniedTools?: string[] }
    | undefined;
  if (!tp?.mode) return "(none)";
  const parts = [tp.mode];
  if (tp.allowedTools?.length)
    parts.push(`allow: ${tp.allowedTools.join(", ")}`);
  if (tp.deniedTools?.length) parts.push(`deny: ${tp.deniedTools.join(", ")}`);
  return parts.join(" | ");
}

function fmtScriptCondition(v: unknown): string {
  const c = v as { script?: string } | undefined;
  return c?.script ? c.script : "(none)";
}

function fmtErrorBehavior(v: unknown): string {
  const eb = v as
    | { onError?: string; maxRetries?: number; retryDelaySec?: number }
    | undefined;
  if (!eb?.onError) return "(none)";
  const parts = [eb.onError];
  if (eb.maxRetries !== undefined) parts.push(`maxRetries=${eb.maxRetries}`);
  if (eb.retryDelaySec !== undefined)
    parts.push(`retryDelaySec=${eb.retryDelaySec}`);
  return parts.join(", ");
}

/**
 * One `label: value` line for a tri-state execution property (undefined =
 * inherit, null = explicitly disabled, value = step-level override) —
 * mirrors the tri-state semantics documented in
 * webview-react-components.instructions.md.
 */
function resolvedLine(
  label: string,
  stepValue: unknown,
  effectiveValue: unknown,
  format: (v: unknown) => string,
  nullLabel = "(none) — explicitly disabled"
): string {
  if (stepValue === null) {
    return `${label}: ${nullLabel}`;
  }
  if (stepValue !== undefined) {
    return `${label}: ${format(stepValue)}`;
  }
  return `${label}: ${format(effectiveValue)} (inherited)`;
}

/**
 * Builds plain-text "Copy Metadata" clipboard content for a step: its
 * resolved execution properties (step → workflow → global precedence, same
 * as the properties drawer), the actual runtime session ID, and the same
 * context-window/token/cost figures shown in the step's hover tooltip
 * (`WorkflowStepItem.tsx`'s `tokenTooltip`) — that tooltip has no way to be
 * copied on its own, which is the main reason this action exists. Reads
 * settings via `getState()` since it only needs a point-in-time snapshot at
 * the moment the menu item is invoked.
 */
export function buildStepMetadataClipboardText({
  step,
  slotNumber,
  isFinalStep = false,
  latestOutput,
  runtimeMeta,
  isCurrent = false,
  liveContextWindow,
}: StepMetadataClipboardInput): string {
  const {
    workflowProperties,
    globalSettings,
    fullGlobalSettings,
    getEffectiveHarness,
    getEffectiveModel,
    getEffectiveExecutionMode,
    getEffectiveAgent,
    getEffectiveResumeSession,
    getEffectiveMcpServers,
    getEffectiveHooks,
    getEffectivePriorContext,
    getEffectiveAdditionalArgs,
    getEffectiveToolPermissions,
    getEffectiveSkills,
    getEffectiveSecrets,
  } = useSettingsStore.getState();

  const stepKind = getStepKindLabel(step.type);
  const executionStep =
    isPromptStep(step) || isScriptStep(step) ? step : undefined;
  const headerLabel = isFinalStep
    ? `Final ${stepKind.toLowerCase()} step`
    : `${stepKind} step ${slotNumber}`;
  const lines: string[] = [
    `${headerLabel}${step.name ? `: ${step.name}` : ""}`,
    "",
    "Execution properties:",
    resolvedLine(
      "executionMode",
      executionStep?.executionMode,
      getEffectiveExecutionMode(),
      fmtString
    ),
  ];

  if (isPromptStep(step)) {
    const stepHarness = isHarnessId(step.harness) ? step.harness : undefined;
    const resolvedSandbox = resolveSandboxRequest(
      step.sandbox,
      workflowProperties.sandbox,
      globalSettings.sandbox
    );
    lines.push(
      resolvedLine("harness", step.harness, getEffectiveHarness(), fmtString),
      resolvedLine(
        "model",
        step.model,
        getEffectiveModel(stepHarness),
        fmtString
      ),
      resolvedLine("agent", step.agent, getEffectiveAgent(), fmtString),
      resolvedLine("skills", step.skills, getEffectiveSkills(), fmtStringArray),
      resolvedLine(
        "secrets",
        step.secrets,
        getEffectiveSecrets(),
        fmtStringArray
      ),
      resolvedLine(
        "resumeSession",
        step.resumeSession,
        getEffectiveResumeSession(),
        fmtBool
      )
    );
    if (
      step.sessionId !== undefined ||
      workflowProperties.sessionId !== undefined
    ) {
      lines.push(
        resolvedLine(
          "sessionId (resume target)",
          step.sessionId,
          workflowProperties.sessionId,
          (v) => String(v)
        )
      );
    }
    lines.push(
      resolvedLine(
        "mcpServers",
        step.mcpServers,
        getEffectiveMcpServers(),
        fmtMcpServers
      ),
      resolvedLine("hooks", step.hooks, getEffectiveHooks(), fmtHooks),
      resolvedLine(
        "priorContext",
        step.priorContext,
        getEffectivePriorContext(),
        (value) => {
          if (value === null || value === undefined) return "(none)";
          return typeof value === "string" && value.length === 0
            ? "(none)"
            : formatPriorContextLabel(
                value as PriorContext,
                step.priorContextDetail ?? PRIOR_CONTEXT_DETAILS.FULL
              );
        }
      ),
      resolvedLine(
        "additionalArgs",
        step.additionalArgs,
        getEffectiveAdditionalArgs(stepHarness),
        fmtString
      ),
      resolvedLine(
        "toolPermissions",
        step.toolPermissions,
        getEffectiveToolPermissions(),
        fmtToolPermissions
      ),
      resolvedLine(
        "sandbox",
        step.sandbox,
        resolveSandboxRequest(
          workflowProperties.sandbox,
          globalSettings.sandbox
        ),
        (value) => sandboxValueLabel(value as boolean | null | undefined),
        sandboxValueLabel(null)
      )
    );
    if (sandboxModeApplies(resolvedSandbox)) {
      lines.push(
        resolvedLine(
          "sandboxMode",
          step.sandboxMode,
          workflowProperties.sandboxMode ?? globalSettings.sandboxMode,
          (value) => String(value)
        )
      );
    }
    lines.push(
      resolvedLine(
        "reasoningEffort",
        step.reasoningEffort,
        workflowProperties.reasoningEffort !== undefined
          ? workflowProperties.reasoningEffort
          : globalSettings.reasoningEffort,
        (value) =>
          value === null || value === undefined
            ? REASONING_EFFORT_UI_LABELS.HARNESS_DEFAULT
            : reasoningEffortLabel(String(value)),
        REASONING_EFFORT_UI_LABELS.HARNESS_DEFAULT
      )
    );
    lines.push(
      resolvedLine(
        "endCondition",
        step.endCondition,
        workflowProperties.endCondition ?? globalSettings.defaultEndCondition,
        fmtScriptCondition
      ),
      resolvedLine(
        "preCondition",
        step.preCondition,
        workflowProperties.preCondition ?? globalSettings.defaultPreCondition,
        fmtScriptCondition
      )
    );
  }

  lines.push(
    resolvedLine(
      "errorBehavior",
      executionStep?.errorBehavior,
      workflowProperties.errorBehavior ?? globalSettings.defaultErrorBehavior,
      fmtErrorBehavior
    )
  );

  const sessionId = getStepSessionId(step, latestOutput, runtimeMeta);
  const elapsed = latestOutput?.elapsed ?? runtimeMeta?.elapsed;
  const runtimeLines: string[] = [];
  if (sessionId) runtimeLines.push(`Session ID: ${sessionId}`);
  if (elapsed !== undefined)
    runtimeLines.push(`Duration: ${formatClockDuration(elapsed * 1000)}`);

  const contextWindow = resolveEffectiveContextWindow({
    isCurrent,
    liveContextWindow,
    latestOutput,
    runtimeContextWindow: runtimeMeta,
  });
  const showCostEstimates =
    fullGlobalSettings?.settings.ui.showCostEstimates !== false;
  runtimeLines.push(
    ...buildAttemptTokenTooltipLines({
      contextWindow,
      harness: latestOutput?.structured?.metadata.harness,
      attemptTokens: latestOutput?.tokens,
      showCostEstimates,
    })
  );

  if (runtimeLines.length > 0) {
    lines.push("", "Runtime:", ...runtimeLines);
  }

  return lines.join("\n");
}
