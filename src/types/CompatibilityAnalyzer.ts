import {
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  CAPABILITY_VERIFICATION_STATUSES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  COMPATIBILITY_SOURCE_TIERS,
  CAPABILITY_DOMAINS,
  isImageRefPath,
  FINAL_STEP_PHASES,
  HARNESS_VERSION_STATUSES,
  HOOK_EVENT_ORDER,
  MCP_CAPABILITY_KEYS,
  SANDBOX_CAPABILITY_KEYS,
  PERMISSION_CAPABILITY_KEYS,
  PERMISSION_MODES,
  permissionModeAppliesToolList,
  PROMPT_INPUT_CAPABILITY_KEYS,
  PROMPT_PROPERTIES,
  type ExecutionMode,
  type HarnessId,
  type HookEvent,
} from "./DashboardConstants";
import { isPromptStep } from "./CtrlYokeTypes";
import type { PromptFile, PromptStep } from "./CtrlYokeTypes";
import { parseAllFileReferences } from "../utils/FileReferenceParser";
import type {
  HookOrigin,
  ResolvedExecutionTarget,
} from "./ExecutionPropertyResolver";
import type {
  CapabilityDeclaration,
  CompatibilityConsumerTarget,
  CompatibilityDiagnostic,
  EffectiveCapabilityState,
  HarnessCapabilityRegistrySnapshot,
} from "./CompatibilityTypes";
import {
  COMPATIBILITY_DIAGNOSTIC_CODES,
  getCompatibilityDiagnosticMessage,
  getCompatibilityDiagnosticRemediation,
  getPermissionFidelityDiagnosticCode,
  getPermissionFidelityDiagnosticSeverity,
  sandboxUnsupportedDiagnostic,
} from "./CompatibilityTypes";
import type { CompatibilityCaveatCode } from "./CompatibilityTypes";
import { isShippedDefaultToolList } from "./CtrlYokeSettings";
import { reasoningEffortDiagnostics } from "./ReasoningEffortDiagnostics";
import type { ModelReasoningEffortLookup } from "./CapabilitiesTypes";
import { versionSatisfies } from "../utils/HarnessVersion";

export interface CompatibilityExecutionTarget {
  consumer: CompatibilityConsumerTarget;
  resolved: ResolvedExecutionTarget;
  /** Full-file image attachments that survived shared reference resolution. */
  imageFileRefs?: readonly string[];
}

/** Reserved for future workspace-scoped compatibility domains. */
export interface CompatibilityWorkspaceState {
  readonly workspaceRoot?: string;
}

export interface CompatibilityAnalyzerInput {
  workflow: PromptFile;
  executionTargets: readonly CompatibilityExecutionTarget[];
  capabilities: HarnessCapabilityRegistrySnapshot;
  modelReasoningEfforts?: ModelReasoningEffortLookup;
  workspace?: CompatibilityWorkspaceState;
}

export type CompatibilityTargetResolver = (
  prompt: PromptStep,
  workflow: PromptFile
) => ResolvedExecutionTarget;

/**
 * Re-target existing consumers at a selected harness without re-resolving
 * their inherited properties. Compatibility validation uses this to answer
 * "what if this workflow ran on X?" while keeping the shared resolver's
 * property provenance intact.
 */
export function retargetCompatibilityTargets(
  executionTargets: readonly CompatibilityExecutionTarget[],
  harnessId: HarnessId
): CompatibilityExecutionTarget[] {
  return executionTargets.map((target) => ({
    ...target,
    resolved: {
      ...target.resolved,
      properties: {
        ...target.resolved.properties,
        harness: harnessId,
      },
    },
  }));
}

/**
 * Enumerate only the AI consumers that currently exist in the definition.
 * The caller supplies the shared resolver; this helper owns no precedence
 * rules and therefore cannot drift from execution.
 */
export function enumerateCompatibilityTargets(
  workflow: PromptFile,
  resolveTarget: CompatibilityTargetResolver
): CompatibilityExecutionTarget[] {
  const targets: CompatibilityExecutionTarget[] = [];
  for (const [stepIndex, step] of (workflow.steps ?? []).entries()) {
    if (step.enabled === false || !isPromptStep(step)) {
      continue;
    }
    const imageFileRefs = getPromptImageFileRefs(step.prompt);
    targets.push({
      consumer: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
      resolved: resolveTarget(step, workflow),
      ...(imageFileRefs ? { imageFileRefs } : {}),
    });
  }

  const finalStep = workflow.finalStep;
  if (finalStep && finalStep.enabled !== false && isPromptStep(finalStep)) {
    const imageFileRefs = getPromptImageFileRefs(finalStep.prompt);
    targets.push({
      consumer: { kind: FINAL_STEP_PHASES.FINAL_STEP },
      resolved: resolveTarget(finalStep, workflow),
      ...(imageFileRefs ? { imageFileRefs } : {}),
    });
  }
  return targets;
}

/** Analyze the enabled permissions consumers in a parsed workflow. */
export function analyzeCompatibility({
  workflow,
  executionTargets,
  capabilities,
  modelReasoningEfforts,
  workspace,
}: CompatibilityAnalyzerInput): CompatibilityDiagnostic[] {
  void workflow;
  void workspace;
  const diagnostics: CompatibilityDiagnostic[] = [];

  for (const target of executionTargets) {
    const harnessId = target.resolved.properties.harness;
    const installed = capabilities.harnesses[harnessId];
    if (!installed?.available) {
      diagnostics.push(
        createDiagnostic(
          COMPATIBILITY_DIAGNOSTIC_CODES.HARNESS_UNAVAILABLE,
          COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
          harnessId,
          "harness",
          target,
          installed?.effective?.permissions?.mode ?? unknownCapabilityState(),
          undefined
        )
      );
      continue;
    }

    if (
      installed.versionAssessment?.status ===
      HARNESS_VERSION_STATUSES.BELOW_MINIMUM
    ) {
      const diagnostic = createDiagnostic(
        COMPATIBILITY_DIAGNOSTIC_CODES.HARNESS_BELOW_MINIMUM,
        COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
        harnessId,
        "harness",
        target,
        installed.effective?.permissions?.mode ?? unknownCapabilityState()
      );
      diagnostics.push({
        ...diagnostic,
        message: getCompatibilityDiagnosticMessage(diagnostic.code, {
          harnessId,
          capability: diagnostic.capability,
          version: installed.versionAssessment,
        }),
      });
    }

    if (capabilities.enabledDomains.includes(CAPABILITY_DOMAINS.SANDBOX)) {
      analyzeSandbox(target, installed, diagnostics);
    }
    if (capabilities.enabledDomains.includes(CAPABILITY_DOMAINS.REASONING)) {
      analyzeReasoningEffort(
        target,
        installed,
        diagnostics,
        modelReasoningEfforts
      );
    }
    if (capabilities.enabledDomains.includes(CAPABILITY_DOMAINS.MCP)) {
      analyzeConfiguredMcpFilters(target, installed, diagnostics);
    }
    if (capabilities.enabledDomains.includes(CAPABILITY_DOMAINS.HOOKS)) {
      analyzeConfiguredHooks(target, installed, diagnostics);
    }
    if (
      capabilities.enabledDomains.includes(CAPABILITY_DOMAINS.PROMPT_INPUTS)
    ) {
      analyzeConfiguredImageInputs(target, installed, diagnostics);
    }

    const permissions = target.resolved.properties.toolPermissions;
    if (!permissions) {
      // `none` mode already resolves to `null` upstream in
      // `resolveToolPermissions`, so it never reaches this point.
      continue;
    }

    if (permissions.mode === PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL) {
      // Every harness natively bypasses all approval/tool-list checks in this
      // mode, so neither the mode nor the (possibly stale, leftover) allow/deny
      // lists have anything to diagnose.
      continue;
    }

    const effective = installed.effective?.permissions;
    if (!capabilities.enabledDomains.includes(CAPABILITY_DOMAINS.PERMISSIONS)) {
      continue;
    }
    if (!effective) {
      continue;
    }

    const sourceTier = target.resolved.sources.toolPermissions;
    const declarations = installed.descriptor.permissions;
    const permissionFields: Array<{
      key: "mode" | "autoMode" | "allowedTools" | "deniedTools";
      used: boolean;
      state: EffectiveCapabilityState;
      caveatCode?: CompatibilityCaveatCode;
      sourceTier?: ResolvedExecutionTarget["sources"]["toolPermissions"];
      propertyPointer?: string;
      isShippedDefaultList?: boolean;
    }> = [
      {
        key: PERMISSION_CAPABILITY_KEYS.MODE,
        used: true,
        state: effective.mode,
        caveatCode: declarations?.mode.caveatCode,
      },
      {
        key: PERMISSION_CAPABILITY_KEYS.AUTO_MODE,
        used: permissions.mode === PERMISSION_MODES.AUTO,
        ...autoModeFieldState(
          effective.autoMode,
          declarations?.autoMode,
          target.resolved.properties.executionMode
        ),
      },
      {
        key: PERMISSION_CAPABILITY_KEYS.ALLOWED_TOOLS,
        used:
          permissions.allowedTools.length > 0 &&
          permissionModeAppliesToolList(
            permissions.mode,
            PERMISSION_CAPABILITY_KEYS.ALLOWED_TOOLS
          ),
        state: effective.allowedTools,
        caveatCode: declarations?.allowedTools.caveatCode,
        isShippedDefaultList: isShippedDefaultToolList(
          PERMISSION_CAPABILITY_KEYS.ALLOWED_TOOLS,
          permissions.allowedTools
        ),
      },
      {
        key: PERMISSION_CAPABILITY_KEYS.DENIED_TOOLS,
        used:
          permissions.deniedTools.length > 0 &&
          permissionModeAppliesToolList(
            permissions.mode,
            PERMISSION_CAPABILITY_KEYS.DENIED_TOOLS
          ),
        state: effective.deniedTools,
        caveatCode: declarations?.deniedTools.caveatCode,
        sourceTier,
        isShippedDefaultList: isShippedDefaultToolList(
          PERMISSION_CAPABILITY_KEYS.DENIED_TOOLS,
          permissions.deniedTools
        ),
      },
    ];

    const autoModeDeclaration = declarations?.autoMode;
    const autoModeOverride =
      autoModeDeclaration?.modeOverrides?.[
        target.resolved.properties.executionMode
      ];
    const autoModeAlreadyUnsupported =
      (autoModeOverride?.fidelity ?? autoModeDeclaration?.fidelity) ===
      CAPABILITY_FIDELITIES.UNSUPPORTED;
    const autoModeVersionGate = autoModeDeclaration?.autoModeMinimumVersion;
    const versionAssessment = installed.versionAssessment;
    if (
      permissions.mode === PERMISSION_MODES.AUTO &&
      !autoModeAlreadyUnsupported &&
      autoModeVersionGate &&
      versionAssessment &&
      (!versionAssessment.installedVersion ||
        !versionSatisfies(
          versionAssessment.installedVersion,
          autoModeVersionGate
        ))
    ) {
      const code = COMPATIBILITY_DIAGNOSTIC_CODES.AUTO_PERMISSION_MODE_FALLBACK;
      diagnostics.push({
        code,
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
        harnessId,
        capability: PERMISSION_CAPABILITY_KEYS.AUTO_MODE,
        consumer: target.consumer,
        sourceTier,
        state: effective.autoMode,
        message: getCompatibilityDiagnosticMessage(code, {
          harnessId,
          capability: PERMISSION_CAPABILITY_KEYS.AUTO_MODE,
        }),
      });
    }

    for (const field of permissionFields) {
      if (!field.used) {
        continue;
      }
      for (const diagnostic of diagnosticsForPermissionField(
        field.key,
        field.state,
        harnessId,
        target,
        field.sourceTier ?? sourceTier,
        field.caveatCode,
        field.propertyPointer,
        field.isShippedDefaultList
      )) {
        diagnostics.push(diagnostic);
      }
    }
  }

  return diagnostics;
}

/**
 * Identify image attachments in authored prompt text for synchronous callers
 * such as CLI validation and the React analyzer. Runtime execution replaces
 * this with the prompt preparer's resolved full-file attachment list.
 */
function getPromptImageFileRefs(prompt: string): readonly string[] | undefined {
  const imageFileRefs = parseAllFileReferences(prompt)
    .filter(
      (reference) =>
        !reference.isDirectory &&
        reference.startLine === undefined &&
        reference.endLine === undefined &&
        isImageRefPath(reference.path)
    )
    .map((reference) => reference.path);
  return imageFileRefs.length > 0 ? imageFileRefs : undefined;
}

function analyzeSandbox(
  target: CompatibilityExecutionTarget,
  installed: NonNullable<
    CompatibilityAnalyzerInput["capabilities"]["harnesses"][HarnessId]
  >,
  diagnostics: CompatibilityDiagnostic[]
): void {
  const { properties, sources } = target.resolved;
  if (properties.sandbox !== true) {
    // An authored mode only matters under `sandbox: true`; the defaults
    // tier always has one, so only a workflow or step value is reported.
    const modePointer = executionPropertyPointer(
      target,
      PROMPT_PROPERTIES.SANDBOX_MODE
    );
    if (modePointer) {
      const code = COMPATIBILITY_DIAGNOSTIC_CODES.SANDBOX_MODE_UNUSED;
      const remediation = getCompatibilityDiagnosticRemediation(code);
      diagnostics.push({
        code,
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.INFO,
        harnessId: properties.harness,
        capability: SANDBOX_CAPABILITY_KEYS.TERMINAL,
        consumer: target.consumer,
        ...(sources.sandboxMode ? { sourceTier: sources.sandboxMode } : {}),
        propertyPointer: modePointer,
        state:
          installed.effective?.sandbox?.terminal ?? unknownCapabilityState(),
        message: getCompatibilityDiagnosticMessage(code, {
          harnessId: properties.harness,
          capability: SANDBOX_CAPABILITY_KEYS.TERMINAL,
        }),
        ...(remediation ? { remediation } : {}),
      });
    }
    return;
  }
  const state = installed.effective?.sandbox?.terminal;
  const declaration = installed.descriptor.sandbox?.terminal;
  // Only a request the harness can't honor is reported. A partial harness's
  // caveat (network follows the harness's own settings) holds for every
  // supported harness, so it is documented rather than flagged per step.
  // An undeclared harness has no sandbox mapper, so it is unsupported too.
  if (
    state &&
    declaration &&
    state.fidelity !== CAPABILITY_FIDELITIES.UNSUPPORTED
  )
    return;
  const sourceTier = sources.sandbox;
  const propertyPointer = executionPropertyPointer(
    target,
    PROMPT_PROPERTIES.SANDBOX
  );
  diagnostics.push({
    ...sandboxUnsupportedDiagnostic({
      harnessId: properties.harness,
      // From `defaults.sandbox` it is skipped with a warning, not refused.
      fromDefaults: sourceTier === COMPATIBILITY_SOURCE_TIERS.DEFAULTS,
      caveatCode: declaration?.caveatCode,
      state: state ?? unknownCapabilityState(),
    }),
    consumer: target.consumer,
    ...(sourceTier ? { sourceTier } : {}),
    ...(propertyPointer ? { propertyPointer } : {}),
  });
}

function analyzeReasoningEffort(
  target: CompatibilityExecutionTarget,
  installed: NonNullable<
    CompatibilityAnalyzerInput["capabilities"]["harnesses"][HarnessId]
  >,
  diagnostics: CompatibilityDiagnostic[],
  modelReasoningEfforts?: ModelReasoningEffortLookup
): void {
  const { properties, sources } = target.resolved;
  const sourceTier = sources.reasoningEffort;
  const propertyPointer = executionPropertyPointer(
    target,
    PROMPT_PROPERTIES.REASONING_EFFORT
  );
  for (const diagnostic of reasoningEffortDiagnostics({
    harnessId: properties.harness,
    level: properties.reasoningEffort,
    model: properties.model,
    modelReasoningEfforts,
    additionalArgs: properties.additionalArgs,
    fromDefaults: sourceTier === COMPATIBILITY_SOURCE_TIERS.DEFAULTS,
    declaration: installed.descriptor.reasoning?.effort,
    state: installed.effective?.reasoning?.effort,
  })) {
    diagnostics.push({
      ...diagnostic,
      consumer: target.consumer,
      ...(sourceTier ? { sourceTier } : {}),
      ...(propertyPointer ? { propertyPointer } : {}),
    });
  }
}

/** Pointer to an authored execution property; none when it comes from settings. */
function executionPropertyPointer(
  target: CompatibilityExecutionTarget,
  key:
    | typeof PROMPT_PROPERTIES.SANDBOX
    | typeof PROMPT_PROPERTIES.SANDBOX_MODE
    | typeof PROMPT_PROPERTIES.REASONING_EFFORT
): string | undefined {
  const sourceTier = target.resolved.sources[key];
  if (!sourceTier || sourceTier === COMPATIBILITY_SOURCE_TIERS.DEFAULTS) {
    return undefined;
  }
  if (sourceTier === COMPATIBILITY_SOURCE_TIERS.WORKFLOW) return `/${key}`;
  return target.consumer.kind === FINAL_STEP_PHASES.QUEUE
    ? `/steps/${target.consumer.stepIndex}/${key}`
    : `/finalStep/${key}`;
}

function analyzeConfiguredImageInputs(
  target: CompatibilityExecutionTarget,
  installed: NonNullable<
    CompatibilityAnalyzerInput["capabilities"]["harnesses"][HarnessId]
  >,
  diagnostics: CompatibilityDiagnostic[]
): void {
  if (!target.imageFileRefs || target.imageFileRefs.length === 0) {
    return;
  }

  const baseState = installed.effective?.promptInputs?.images;
  const declaration = installed.descriptor.promptInputs?.images;
  if (!baseState || !declaration) {
    return;
  }

  const modeOverride =
    declaration.modeOverrides?.[target.resolved.properties.executionMode];
  const state = modeOverride
    ? {
        ...baseState,
        fidelity: modeOverride.fidelity,
        mechanism: modeOverride.mechanism,
      }
    : baseState;

  const code =
    state.fidelity === CAPABILITY_FIDELITIES.UNSUPPORTED
      ? COMPATIBILITY_DIAGNOSTIC_CODES.IMAGE_INPUT_UNSUPPORTED
      : state.fidelity === CAPABILITY_FIDELITIES.PARTIAL
        ? COMPATIBILITY_DIAGNOSTIC_CODES.IMAGE_INPUT_PARTIAL
        : state.verification === CAPABILITY_VERIFICATION_STATUSES.UNKNOWN
          ? COMPATIBILITY_DIAGNOSTIC_CODES.IMAGE_INPUT_UNVERIFIED
          : undefined;
  if (!code) {
    return;
  }

  const propertyPointer =
    target.consumer.kind === FINAL_STEP_PHASES.QUEUE
      ? `/steps/${target.consumer.stepIndex}/prompt`
      : "/finalStep/prompt";
  const harnessId = target.resolved.properties.harness;
  diagnostics.push({
    code,
    severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
    harnessId,
    capability: PROMPT_INPUT_CAPABILITY_KEYS.IMAGES,
    consumer: target.consumer,
    propertyPointer,
    sourceTier: COMPATIBILITY_SOURCE_TIERS.PROMPT,
    state,
    message: getCompatibilityDiagnosticMessage(code, {
      harnessId,
      capability: PROMPT_INPUT_CAPABILITY_KEYS.IMAGES,
      caveatCode: modeOverride?.caveatCode ?? declaration.caveatCode,
    }),
    ...(getCompatibilityDiagnosticRemediation(code)
      ? { remediation: getCompatibilityDiagnosticRemediation(code) }
      : {}),
  });
}

function analyzeConfiguredMcpFilters(
  target: CompatibilityExecutionTarget,
  installed: NonNullable<
    CompatibilityAnalyzerInput["capabilities"]["harnesses"][HarnessId]
  >,
  diagnostics: CompatibilityDiagnostic[]
): void {
  const servers = target.resolved.properties.mcpServers;
  if (!Array.isArray(servers)) {
    return;
  }

  const state = installed.effective?.mcp?.perServerToolFiltering;
  const declaration = installed.descriptor.mcp?.perServerToolFiltering;
  if (!state || !declaration) {
    return;
  }

  const sourceTier = target.resolved.sources.mcpServers;
  for (const [serverIndex, server] of servers.entries()) {
    if (
      typeof server !== "object" ||
      server === null ||
      (server.deniedTools?.length ?? 0) === 0
    ) {
      continue;
    }

    const code =
      state.fidelity === CAPABILITY_FIDELITIES.UNSUPPORTED
        ? COMPATIBILITY_DIAGNOSTIC_CODES.MCP_FILTERING_UNSUPPORTED
        : state.fidelity === CAPABILITY_FIDELITIES.PARTIAL
          ? COMPATIBILITY_DIAGNOSTIC_CODES.MCP_FILTERING_PARTIAL
          : state.verification === CAPABILITY_VERIFICATION_STATUSES.UNKNOWN
            ? COMPATIBILITY_DIAGNOSTIC_CODES.MCP_FILTERING_UNVERIFIED
            : undefined;
    if (!code) {
      continue;
    }
    const propertyPointer = getMcpServerFilterPointer(target, serverIndex);
    const remediation = getCompatibilityDiagnosticRemediation(code);

    diagnostics.push({
      code,
      severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
      harnessId: target.resolved.properties.harness,
      capability: MCP_CAPABILITY_KEYS.PER_SERVER_TOOL_FILTERING,
      consumer: target.consumer,
      ...(sourceTier ? { sourceTier } : {}),
      ...(propertyPointer ? { propertyPointer } : {}),
      state,
      message: getCompatibilityDiagnosticMessage(code, {
        harnessId: target.resolved.properties.harness,
        capability: MCP_CAPABILITY_KEYS.PER_SERVER_TOOL_FILTERING,
        caveatCode: declaration.caveatCode,
      }),
      ...(remediation ? { remediation } : {}),
    });
  }
}

function analyzeConfiguredHooks(
  target: CompatibilityExecutionTarget,
  installed: NonNullable<
    CompatibilityAnalyzerInput["capabilities"]["harnesses"][HarnessId]
  >,
  diagnostics: CompatibilityDiagnostic[]
): void {
  const hooks = target.resolved.properties.hooks;
  if (!Array.isArray(hooks) || hooks.length === 0) {
    return;
  }

  const effectiveHooks = installed.effective?.hooks;
  const declarations = installed.descriptor.hooks;
  if (!effectiveHooks) {
    return;
  }

  for (const [hookIndex, hook] of hooks.entries()) {
    const origin = target.resolved.hookOrigins?.[hookIndex];
    const sourceTier = origin?.tier ?? target.resolved.sources.hooks;
    const event = hook.event as HookEvent;
    if (!HOOK_EVENT_ORDER.includes(event)) {
      continue;
    }
    const state = effectiveHooks[event];
    if (!state) {
      continue;
    }

    const base = {
      harnessId: target.resolved.properties.harness,
      capability: event,
      consumer: target.consumer,
      sourceTier,
      state,
    };
    if (state.fidelity === CAPABILITY_FIDELITIES.UNSUPPORTED) {
      diagnostics.push(
        createHookDiagnostic(
          COMPATIBILITY_DIAGNOSTIC_CODES.HOOK_EVENT_UNSUPPORTED,
          base,
          origin,
          declarations?.[event]?.caveatCode
        )
      );
    } else if (state.fidelity === CAPABILITY_FIDELITIES.PARTIAL) {
      diagnostics.push(
        createHookDiagnostic(
          COMPATIBILITY_DIAGNOSTIC_CODES.HOOK_EVENT_PARTIAL,
          base,
          origin,
          declarations?.[event]?.caveatCode
        )
      );
    }

    if (
      state.fidelity !== CAPABILITY_FIDELITIES.UNSUPPORTED &&
      state.verification === CAPABILITY_VERIFICATION_STATUSES.UNKNOWN
    ) {
      diagnostics.push(
        createHookDiagnostic(
          COMPATIBILITY_DIAGNOSTIC_CODES.HOOK_EVENT_UNVERIFIED,
          base,
          origin
        )
      );
    }
  }
}

function createHookDiagnostic(
  code: string,
  base: {
    harnessId: HarnessId;
    capability: HookEvent;
    consumer: CompatibilityConsumerTarget;
    sourceTier?: ResolvedExecutionTarget["sources"]["hooks"];
    state: EffectiveCapabilityState;
  },
  origin: HookOrigin | undefined,
  caveatCode?: CompatibilityCaveatCode
): CompatibilityDiagnostic {
  const propertyPointer = origin
    ? getHookPropertyPointer(base.consumer, origin)
    : undefined;
  return {
    code,
    severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
    harnessId: base.harnessId,
    capability: base.capability,
    consumer: base.consumer,
    ...(base.sourceTier ? { sourceTier: base.sourceTier } : {}),
    ...(propertyPointer ? { propertyPointer } : {}),
    state: base.state,
    message: getCompatibilityDiagnosticMessage(code, {
      harnessId: base.harnessId,
      capability: base.capability,
      caveatCode,
    }),
    ...(getCompatibilityDiagnosticRemediation(code)
      ? { remediation: getCompatibilityDiagnosticRemediation(code) }
      : {}),
  };
}

/**
 * The auto-mode state for one execution mode. Copilot's judge is headless
 * only, so its declaration overrides interactive to `unsupported`; the mapper
 * reads the same override at launch, so both report the same fallback.
 */
function autoModeFieldState(
  state: EffectiveCapabilityState,
  declaration: CapabilityDeclaration | undefined,
  executionMode: ExecutionMode
): { state: EffectiveCapabilityState; caveatCode?: CompatibilityCaveatCode } {
  const override = declaration?.modeOverrides?.[executionMode];
  if (!override) {
    return { state, caveatCode: declaration?.caveatCode };
  }
  return {
    state: {
      ...state,
      fidelity: override.fidelity,
      mechanism: override.mechanism,
    },
    caveatCode: override.caveatCode ?? declaration?.caveatCode,
  };
}

function diagnosticsForPermissionField(
  key: "mode" | "autoMode" | "allowedTools" | "deniedTools",
  state: EffectiveCapabilityState,
  harnessId: HarnessId,
  target: CompatibilityExecutionTarget,
  sourceTier: ResolvedExecutionTarget["sources"]["toolPermissions"],
  caveatCode?: CompatibilityCaveatCode,
  propertyPointer?: string,
  isShippedDefaultList = false
): CompatibilityDiagnostic[] {
  const diagnostics: CompatibilityDiagnostic[] = [];
  const base = {
    harnessId,
    capability: key,
    target,
    sourceTier,
    state,
  };

  const fidelityCode = getPermissionFidelityDiagnosticCode(
    key,
    state.fidelity,
    caveatCode
  );
  if (fidelityCode) {
    diagnostics.push(
      createDiagnostic(
        fidelityCode,
        getPermissionFidelityDiagnosticSeverity(
          state.fidelity,
          caveatCode,
          isShippedDefaultList
        ),
        base.harnessId,
        base.capability,
        base.target,
        base.state,
        base.sourceTier,
        key,
        caveatCode,
        propertyPointer
      )
    );
  }

  // An `unsupported` fidelity is an architectural fact ("Codex uses sandbox
  // modes instead"), not a claim that erodes with the installed CLI version —
  // the NOT_ENFORCED diagnostic above already explains it in full. Layering an
  // "unverified" diagnostic on top would incorrectly suggest we merely haven't
  // checked, when we deliberately know this harness has no equivalent.
  if (
    key !== PERMISSION_CAPABILITY_KEYS.AUTO_MODE &&
    state.fidelity !== CAPABILITY_FIDELITIES.UNSUPPORTED &&
    state.verification === CAPABILITY_VERIFICATION_STATUSES.UNKNOWN
  ) {
    diagnostics.push(
      createDiagnostic(
        key === PERMISSION_CAPABILITY_KEYS.MODE
          ? COMPATIBILITY_DIAGNOSTIC_CODES.PERMISSION_MODE_UNVERIFIED
          : key === PERMISSION_CAPABILITY_KEYS.ALLOWED_TOOLS
            ? COMPATIBILITY_DIAGNOSTIC_CODES.ALLOWED_TOOLS_UNVERIFIED
            : COMPATIBILITY_DIAGNOSTIC_CODES.DENIED_TOOLS_UNVERIFIED,
        COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
        base.harnessId,
        base.capability,
        base.target,
        base.state,
        base.sourceTier,
        key,
        undefined,
        propertyPointer
      )
    );
  }

  return diagnostics;
}

/** Resolve the JSON pointer for an effective hook's authored event field. */
export function getHookPropertyPointer(
  consumer: CompatibilityConsumerTarget,
  origin: HookOrigin
): string | undefined {
  if (origin.tier === COMPATIBILITY_SOURCE_TIERS.DEFAULTS) {
    return undefined;
  }
  const base =
    consumer.kind === FINAL_STEP_PHASES.QUEUE
      ? `/steps/${consumer.stepIndex}`
      : "/finalStep";
  return origin.tier === COMPATIBILITY_SOURCE_TIERS.PROMPT
    ? `${base}/hooks/${origin.index}/event`
    : `/hooks/${origin.index}/event`;
}

function createDiagnostic(
  code: string,
  severity: CompatibilityDiagnostic["severity"],
  harnessId: HarnessId,
  capability: string,
  target: CompatibilityExecutionTarget,
  state: EffectiveCapabilityState,
  sourceTier?: ResolvedExecutionTarget["sources"]["toolPermissions"],
  permissionKey?: "mode" | "autoMode" | "allowedTools" | "deniedTools",
  caveatCode?: CompatibilityCaveatCode,
  propertyPointer?: string
): CompatibilityDiagnostic {
  const pointerBase =
    target.consumer.kind === FINAL_STEP_PHASES.QUEUE
      ? `/steps/${target.consumer.stepIndex}`
      : "/finalStep";
  const remediation = getCompatibilityDiagnosticRemediation(code);
  return {
    code,
    severity,
    harnessId,
    capability,
    consumer: target.consumer,
    ...(sourceTier ? { sourceTier } : {}),
    ...(propertyPointer
      ? { propertyPointer }
      : sourceTier &&
          sourceTier !== COMPATIBILITY_SOURCE_TIERS.DEFAULTS &&
          permissionKey
        ? {
            propertyPointer:
              sourceTier === COMPATIBILITY_SOURCE_TIERS.PROMPT
                ? `${pointerBase}/toolPermissions/${permissionKey}`
                : `/toolPermissions/${permissionKey}`,
          }
        : {}),
    state,
    message: getCompatibilityDiagnosticMessage(code, {
      harnessId,
      capability,
      caveatCode,
    }),
    ...(remediation ? { remediation } : {}),
  };
}

function getMcpServerFilterPointer(
  target: CompatibilityExecutionTarget,
  serverIndex: number
): string | undefined {
  const sourceTier = target.resolved.sources.mcpServers;
  if (!sourceTier || sourceTier === COMPATIBILITY_SOURCE_TIERS.DEFAULTS) {
    return undefined;
  }

  const pointerBase =
    target.consumer.kind === FINAL_STEP_PHASES.QUEUE
      ? `/steps/${target.consumer.stepIndex}`
      : "/finalStep";
  return sourceTier === COMPATIBILITY_SOURCE_TIERS.PROMPT
    ? `${pointerBase}/mcpServers/${serverIndex}/deniedTools`
    : `/mcpServers/${serverIndex}/deniedTools`;
}

/**
 * Fallback state for a harness with no usable declaration (an unavailable
 * harness has nothing installed to evaluate). `unsupported` is the only
 * fidelity that may pair with mechanism `none` — a supported fidelity must
 * always name a real mechanism.
 */
function unknownCapabilityState(): EffectiveCapabilityState {
  return {
    fidelity: CAPABILITY_FIDELITIES.UNSUPPORTED,
    mechanism: CAPABILITY_MECHANISMS.NONE,
    verification: CAPABILITY_VERIFICATION_STATUSES.UNKNOWN,
  };
}
