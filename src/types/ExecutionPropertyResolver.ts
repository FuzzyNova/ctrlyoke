import {
  CONDITION_PRESET_UNRESOLVED_REASONS,
  isReferenceUnresolvedInParent,
  markReferenceUnresolvedInParent,
  resolveConditionPreset,
  type ConditionPresetResolution,
  type ResolvedConditionByUseSite,
} from "./ConditionPresetResolver";
import {
  EXECUTION_MODES,
  CTRLYOKE_MCP_MODES,
  MCP_SERVER_IDS,
  MCP_SKILL_NAMES,
  PERMISSION_MODES,
  HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC,
  HEADLESS_APPROVAL_POLICIES,
  PRIOR_CONTEXT_KEYWORDS,
  CONDITION_USE_SITES,
  type ExecutionMode,
  type HarnessId,
  type CtrlYokeMcpMode,
  PRIOR_CONTEXT_DETAILS,
  DEFAULT_SANDBOX_MODE,
  type PriorContextDetail,
  type SandboxMode,
  type SandboxRequest,
} from "./DashboardConstants";
import type {
  ConditionPresetReference,
  EndCondition,
  ErrorBehavior,
  McpServerConfig,
  PreCondition,
  PriorContext,
  PromptFile,
  PromptStep,
  ScriptStep,
  ScriptStepReference,
  ToolPermissionsOverride,
  UserHookConfig,
  WorkflowUsageGuard,
} from "./CtrlYokeTypes";
import type {
  ResolvedProperties,
  ToolPermissionConfig,
} from "./ExecutionPropertyTypes";
import {
  MCP_COORDINATION_TOOL_NAMES,
  MCP_WORKFLOW_MUTATION_TOOL_NAMES,
  MCP_WORKFLOW_TOOL_NAMES,
} from "../utils/McpToolDefinitions";

export const RESOLUTION_SOURCES = {
  PROMPT: "prompt",
  WORKFLOW: "workflow",
  DEFAULTS: "defaults",
} as const;
export type ResolutionSource =
  (typeof RESOLUTION_SOURCES)[keyof typeof RESOLUTION_SOURCES];

/** Platform-neutral defaults supplied by a settings/capability adapter. */
export interface ExecutionPropertyDefaults {
  harness: HarnessId;
  modelsByHarness: Partial<Record<HarnessId, string>>;
  additionalArgsByHarness: Partial<Record<HarnessId, string>>;
  executionMode: ExecutionMode;
  ctrlyokeMcpMode?: CtrlYokeMcpMode;
  agent?: string | null;
  skills?: string[] | null;
  secrets?: string[] | null;
  resumeSession: boolean;
  mcpServers?: (string | McpServerConfig)[] | null;
  hooks?: UserHookConfig[] | null;
  sessionId?: string | number;
  endCondition?: EndCondition | null;
  defaultMaxRetries?: number;
  preCondition?: PreCondition | null;
  priorContext?: PriorContext;
  priorContextDetail?: PriorContextDetail;
  toolPermissions?: ToolPermissionsOverride | null;
  sandbox?: SandboxRequest;
  sandboxMode?: SandboxMode;
  /** `defaults.reasoningEfforts`: the default effort per harness; absent or null is None. */
  reasoningEffortByHarness?: Partial<Record<HarnessId, string | null>>;
  errorBehavior?: ErrorBehavior | null;
}

export interface ExecutionResolutionContext {
  defaults: ExecutionPropertyDefaults;
  hostCanProvidePty: boolean;
  substituteConditionReference?: (
    reference: ConditionPresetReference,
    site: ConditionField,
    presets: PromptFile["conditions"]
  ) => {
    reference: ConditionPresetReference;
    conditions: PromptFile["conditions"];
  };
}

type ConditionField = "endCondition" | "preCondition";

export function resolveAuthoredCondition<Site extends ConditionField>(
  workflow: Pick<PromptFile, "conditions">,
  reference: ConditionPresetReference,
  site: Site,
  context?: Pick<ExecutionResolutionContext, "substituteConditionReference"> & {
    defaultMaxRetries?: number;
  }
): ConditionPresetResolution<ResolvedConditionByUseSite[Site]> {
  try {
    const effective = context?.substituteConditionReference?.(
      reference,
      site,
      workflow.conditions
    );
    if (effective) {
      return resolveConditionPreset(
        effective.conditions,
        effective.reference,
        site,
        context?.defaultMaxRetries
      );
    }
    // A numeric placeholder is validated against the preset at dispatch,
    // when its value is available. Other attachment rules still apply.
    if (
      site === CONDITION_USE_SITES.END_CONDITION &&
      typeof reference.maxRetries === "string"
    ) {
      const { maxRetries, ...rest } = reference;
      const result = resolveConditionPreset(
        workflow.conditions,
        rest,
        site,
        context?.defaultMaxRetries
      );
      return result.resolved
        ? { resolved: true, value: { ...result.value, maxRetries } }
        : result;
    }
    return resolveConditionPreset(
      workflow.conditions,
      reference,
      site,
      context?.defaultMaxRetries
    );
  } catch (error) {
    return {
      resolved: false,
      reason: CONDITION_PRESET_UNRESOLVED_REASONS.SUBSTITUTION_FAILED,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * An inherited root condition as an inline child receives it. A reference is
 * written in the parent, so it resolves against the parent's `conditions`
 * here and the child gets the resolved condition. A reference the parent
 * cannot resolve becomes a marker, never the bare reference: the child's own
 * preset of the same name must not satisfy it. Pure and never throws.
 *
 * No `{{var}}` substitution happens here: `params` become `env` values and
 * override prompts stay authored text, which the child substitutes once, as
 * resolved-property fields, when it dispatches.
 */
export function resolveInheritedCondition<Site extends ConditionField>(
  parent: Pick<PromptFile, "conditions">,
  value:
    | ResolvedConditionByUseSite[Site]
    | ConditionPresetReference
    | null
    | undefined,
  site: Site,
  defaultMaxRetries?: number
):
  | ResolvedConditionByUseSite[Site]
  | ConditionPresetReference
  | null
  | undefined {
  if (!value || !("use" in value) || isReferenceUnresolvedInParent(value)) {
    return value;
  }
  const result = resolveAuthoredCondition(parent, value, site, {
    defaultMaxRetries,
  });
  return result.resolved
    ? result.value
    : markReferenceUnresolvedInParent(value);
}

/**
 * Resolve a script step reference against its workflow's `conditions`. The
 * result is an ordinary script step: the step fields stay as authored and the
 * check fields come from the `any` preset, with `params` merged into `env`.
 * Never throws; an unresolved result carries the reason.
 */
export function resolveScriptStepReference(
  workflow: Pick<PromptFile, "conditions">,
  step: ScriptStepReference
): ConditionPresetResolution<ScriptStep> {
  const result = resolveConditionPreset(
    workflow.conditions,
    { use: step.use, ...(step.params && { params: step.params }) },
    CONDITION_USE_SITES.SCRIPT_STEP
  );
  if (!result.resolved) return result;
  const { use: _use, params: _params, ...stepFields } = step;
  return {
    resolved: true,
    value: { ...stepFields, ...result.value },
  };
}

export interface ResolvedExecutionTarget {
  properties: ResolvedProperties;
  sources: Partial<Record<keyof ResolvedProperties, ResolutionSource>>;
  /** Origin of each effective hook, in the same order as `properties.hooks`. */
  hookOrigins?: HookOrigin[];
}

export interface HookOrigin {
  tier: ResolutionSource;
  index: number;
}

/**
 * Which families of ctrlyoke tools effective properties actually deliver, by
 * any mechanism. Every field folds the ctrlyoke entry's `deniedTools`, so a
 * step that attaches the server but denies a whole family reads as not having
 * that family, so explicit `deniedTools` remains the single way to opt out of
 * a subset of the attached server or skill surface.
 */
export interface CtrlYokeToolFamilies {
  /** At least one ctrlyoke tool survives, so the server/skill is worth attaching. */
  any: boolean;
  /** A step-list mutating tool survives. */
  mutation: boolean;
  /** A workflow tool survives, so the workflow skill has something to document. */
  workflow: boolean;
  /** A coordination tool survives, so the coordination skill does too. */
  coordination: boolean;
}

const NO_CTRLYOKE_TOOLS: CtrlYokeToolFamilies = {
  any: false,
  mutation: false,
  workflow: false,
  coordination: false,
};

/** An `mcpServers` entry: a server id, or a server config object. */
type McpServerEntry = string | { readonly id?: unknown };

/** The `mcpServers` entry that attaches the built-in ctrlyoke server, if any. */
export function findCtrlYokeServerEntry<Entry extends McpServerEntry>(
  servers: readonly Entry[] | null | undefined
): Entry | undefined {
  return (servers ?? []).find(
    (server) =>
      server === MCP_SERVER_IDS.CTRLYOKE ||
      (typeof server === "object" &&
        server !== null &&
        server.id === MCP_SERVER_IDS.CTRLYOKE)
  );
}

/** Whether an `mcpServers` list attaches the built-in ctrlyoke server. */
export function includesCtrlYokeServer(
  servers: readonly McpServerEntry[] | null | undefined
): boolean {
  return findCtrlYokeServerEntry(servers) !== undefined;
}

/**
 * The ctrlyoke entry's denied tool names, or `undefined` when the server is
 * not attached at all — the two cases callers must keep apart, since "denies
 * nothing" and "is not here" both produce an empty denial list.
 */
function resolveCtrlYokeDenials(
  properties: Pick<ResolvedProperties, "mcpServers">
): Set<string> | undefined {
  const entry = findCtrlYokeServerEntry(properties.mcpServers);
  if (entry === undefined) return undefined;
  return new Set(typeof entry === "object" ? (entry.deniedTools ?? []) : []);
}

/**
 * The ctrlyoke tools this step has denied. Used to keep a denied tool out of
 * the generated built-in skills, which are the whole tool surface in
 * `ctrlyokeMcpMode: "skill"` mode.
 */
export function ctrlYokeDeniedToolNames(
  properties: Pick<ResolvedProperties, "mcpServers">
): readonly string[] {
  return [...(resolveCtrlYokeDenials(properties) ?? [])];
}

/**
 * Resolve the ctrlyoke tool families an effective `mcpServers` list delivers.
 * Keep this pure so the resolver remains safe to use in the webview bundle;
 * provider infrastructure re-exports it for core consumers.
 */
export function ctrlYokeToolFamilies(
  properties: Pick<ResolvedProperties, "mcpServers">
): CtrlYokeToolFamilies {
  const denied = resolveCtrlYokeDenials(properties);
  if (denied === undefined) return NO_CTRLYOKE_TOOLS;

  const survives = (names: readonly string[]): boolean =>
    names.some((name) => !denied.has(name));

  const workflow = survives(MCP_WORKFLOW_TOOL_NAMES);
  const coordination = survives(MCP_COORDINATION_TOOL_NAMES);
  return {
    any: workflow || coordination,
    mutation: survives(MCP_WORKFLOW_MUTATION_TOOL_NAMES),
    workflow,
    coordination,
  };
}

export function selectExecutionProperty<T>(
  promptValue: T | undefined,
  workflowValue: T | undefined,
  defaultValue: T
): { value: T; source: ResolutionSource } {
  if (promptValue !== undefined) {
    return { value: promptValue, source: "prompt" };
  }
  if (workflowValue !== undefined) {
    return { value: workflowValue, source: "workflow" };
  }
  return { value: defaultValue, source: "defaults" };
}

function resolveAgent(
  prompt: PromptStep,
  workflow: PromptFile,
  defaults: ExecutionPropertyDefaults
): { value: string | undefined; source: ResolutionSource } {
  const selected = selectExecutionProperty(
    prompt.agent,
    workflow.agent,
    defaults.agent
  );
  return { value: selected.value || undefined, source: selected.source };
}

function resolveSkills(
  prompt: PromptStep,
  workflow: PromptFile,
  defaults: ExecutionPropertyDefaults
): { value: string[] | undefined; source: ResolutionSource } {
  const selected = selectExecutionProperty(
    prompt.skills,
    workflow.skills,
    defaults.skills
  );
  return {
    value:
      Array.isArray(selected.value) && selected.value.length > 0
        ? selected.value
        : undefined,
    source: selected.source,
  };
}

function resolveSecrets(
  prompt: PromptStep,
  workflow: PromptFile,
  defaults: ExecutionPropertyDefaults
): { value: string[] | undefined; source: ResolutionSource } {
  const selected = selectExecutionProperty(
    prompt.secrets,
    workflow.secrets,
    defaults.secrets
  );
  return {
    value:
      Array.isArray(selected.value) && selected.value.length > 0
        ? selected.value
        : undefined,
    source: selected.source,
  };
}

function resolveHooks(
  prompt: PromptStep,
  workflow: PromptFile,
  defaults: ExecutionPropertyDefaults
): {
  value: UserHookConfig[] | null;
  source: ResolutionSource;
  origins: HookOrigin[];
} {
  if (prompt.hooks === null) {
    return { value: null, source: "prompt", origins: [] };
  }
  if (prompt.hooks === undefined && workflow.hooks === null) {
    return { value: null, source: "workflow", origins: [] };
  }

  const workflowTier =
    workflow.hooks !== undefined && workflow.hooks !== null
      ? RESOLUTION_SOURCES.WORKFLOW
      : RESOLUTION_SOURCES.DEFAULTS;
  const workflowHooks = workflow.hooks ?? defaults.hooks ?? [];
  if (prompt.hooks === undefined || prompt.hooks.length === 0) {
    return {
      value: workflowHooks,
      source: workflowTier,
      origins: workflowHooks.map((_, index) => ({
        tier: workflowTier,
        index,
      })),
    };
  }

  const eventMap = new Map<
    UserHookConfig["event"],
    { hook: UserHookConfig; origin: HookOrigin }[]
  >();
  for (const [index, hook] of workflowHooks.entries()) {
    if (!eventMap.has(hook.event)) eventMap.set(hook.event, []);
    eventMap.get(hook.event)!.push({
      hook,
      origin: { tier: workflowTier, index },
    });
  }
  const promptEvents = new Set(prompt.hooks.map((hook) => hook.event));
  for (const event of promptEvents) {
    eventMap.set(
      event,
      prompt.hooks.flatMap((hook, index) =>
        hook.event === event
          ? [{ hook, origin: { tier: RESOLUTION_SOURCES.PROMPT, index } }]
          : []
      )
    );
  }
  const entries = [...eventMap.values()].flat();
  return {
    value: entries.map(({ hook }) => hook),
    source: RESOLUTION_SOURCES.PROMPT,
    origins: entries.map(({ origin }) => origin),
  };
}

export function resolveSessionId(
  prompt: PromptStep,
  workflow: PromptFile,
  defaults: ExecutionPropertyDefaults
): { value: string | number | undefined; source: ResolutionSource } {
  if (prompt.sessionId !== undefined && prompt.sessionId !== "") {
    return { value: prompt.sessionId, source: "prompt" };
  }
  if (prompt.sessionId === "" && prompt.resumeSession !== undefined) {
    return { value: undefined, source: "prompt" };
  }
  if (workflow.sessionId !== undefined && workflow.sessionId !== "") {
    return { value: workflow.sessionId, source: "workflow" };
  }
  if (defaults.sessionId !== undefined && defaults.sessionId !== "") {
    return { value: defaults.sessionId, source: "defaults" };
  }
  return { value: undefined, source: "defaults" };
}

export function resolveNullable<T>(
  promptValue: T | null | undefined,
  workflowValue: T | null | undefined,
  defaultValue: T | null | undefined
): { value: T | undefined; source: ResolutionSource } {
  const selected = selectExecutionProperty(
    promptValue,
    workflowValue,
    defaultValue
  );
  return { value: selected.value ?? undefined, source: selected.source };
}

/**
 * The quota guard a workflow runs with: its own `usageGuard`, or the settings
 * `defaults.usageGuard` when it sets none. `null` at the workflow turns the
 * guard off over a settings default; `undefined` means no guard.
 */
export function resolveWorkflowUsageGuard(
  workflowValue: WorkflowUsageGuard | null | undefined,
  defaultValue: WorkflowUsageGuard | null | undefined
): WorkflowUsageGuard | undefined {
  return resolveNullable(undefined, workflowValue, defaultValue).value;
}

/**
 * Whether a step inherits the workflow's harness-scoped values (`model`,
 * `reasoningEffort` and `additionalArgs`). Those values are written for the workflow's own harness,
 * so a step that runs on a different harness skips them and falls through to
 * the settings default for its own harness instead.
 */
export function inheritsWorkflowHarnessScopedValues(
  stepHarness: HarnessId,
  workflowHarness: HarnessId
): boolean {
  return stepHarness === workflowHarness;
}

/**
 * Resolve the effective harness and model reported or used for one step.
 * Runtime values take precedence over authored values; the workflow model is
 * inherited only by steps on the workflow's harness.
 */
export function resolveStepHarnessAndModel(
  step: Pick<PromptStep, "harness" | "model" | "_runtime">,
  workflow: Pick<PromptFile, "harness" | "model">,
  defaults: {
    harness: HarnessId;
    /** Resolved run model, used when the step inherits the workflow harness. */
    model?: string;
    modelForHarness(harness: HarnessId): string | undefined;
  }
): { harness: HarnessId; model: string | undefined } {
  const harness =
    step._runtime?.harness ??
    step.harness ??
    workflow.harness ??
    defaults.harness;
  const inheritsWorkflowModel = inheritsWorkflowHarnessScopedValues(
    harness,
    workflow.harness ?? defaults.harness
  );
  return {
    harness,
    model:
      step._runtime?.model ??
      step.model ??
      (inheritsWorkflowModel
        ? (workflow.model ??
          defaults.model ??
          defaults.modelForHarness(harness))
        : defaults.modelForHarness(harness)),
  };
}

function resolveAdditionalArgs(
  prompt: PromptStep,
  workflow: PromptFile,
  defaults: ExecutionPropertyDefaults,
  harness: HarnessId,
  inheritsWorkflowValue: boolean
): { value: string | undefined; source: ResolutionSource } {
  const promptValue = prompt.additionalArgs;
  if (promptValue !== undefined) {
    return {
      value:
        promptValue === null || promptValue === "" ? undefined : promptValue,
      source: "prompt",
    };
  }
  const workflowValue = inheritsWorkflowValue
    ? workflow.additionalArgs
    : undefined;
  if (workflowValue !== undefined) {
    return {
      value:
        workflowValue === null || workflowValue === ""
          ? undefined
          : workflowValue,
      source: "workflow",
    };
  }
  return {
    value: defaults.additionalArgsByHarness[harness] || undefined,
    source: "defaults",
  };
}

function resolveToolPermissions(
  prompt: PromptStep,
  workflow: PromptFile,
  defaults: ExecutionPropertyDefaults
): { value: ToolPermissionConfig | null; source: ResolutionSource } {
  const selected = selectExecutionProperty(
    prompt.toolPermissions,
    workflow.toolPermissions,
    defaults.toolPermissions
  );
  const effective = selected.value;
  if (
    effective === null ||
    effective === undefined ||
    effective.mode === PERMISSION_MODES.NONE
  ) {
    return { value: null, source: selected.source };
  }
  const headlessApprovals =
    prompt.toolPermissions?.headlessApprovals ??
    workflow.toolPermissions?.headlessApprovals ??
    defaults.toolPermissions?.headlessApprovals ??
    HEADLESS_APPROVAL_POLICIES.DENY;
  const headlessApprovalTimeoutSec =
    prompt.toolPermissions?.headlessApprovalTimeoutSec ??
    workflow.toolPermissions?.headlessApprovalTimeoutSec ??
    defaults.toolPermissions?.headlessApprovalTimeoutSec ??
    HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC;
  return {
    value: {
      mode: effective.mode ?? PERMISSION_MODES.ALLOW_ALL,
      allowedTools: effective.allowedTools ?? [],
      deniedTools: effective.deniedTools ?? [],
      ...(headlessApprovals !== HEADLESS_APPROVAL_POLICIES.DENY
        ? { headlessApprovals }
        : {}),
      ...(headlessApprovalTimeoutSec !== HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC
        ? { headlessApprovalTimeoutSec }
        : {}),
    },
    source: selected.source,
  };
}

/** Resolve effective execution properties without platform or process-global dependencies. */
export function resolveExecutionProperties(
  prompt: PromptStep,
  workflow: PromptFile,
  context: ExecutionResolutionContext
): ResolvedExecutionTarget {
  const { defaults } = context;
  const harness = selectExecutionProperty(
    prompt.harness,
    workflow.harness,
    defaults.harness
  );
  const inheritsHarnessScoped = inheritsWorkflowHarnessScopedValues(
    harness.value,
    workflow.harness ?? defaults.harness
  );
  const model = selectExecutionProperty(
    prompt.model,
    inheritsHarnessScoped ? workflow.model : undefined,
    defaults.modelsByHarness[harness.value] ?? ""
  );
  const executionMode = selectExecutionProperty(
    prompt.executionMode,
    workflow.executionMode,
    defaults.executionMode
  );
  const agent = resolveAgent(prompt, workflow, defaults);
  const skills = resolveSkills(prompt, workflow, defaults);
  const secrets = resolveSecrets(prompt, workflow, defaults);
  const resumeSession = selectExecutionProperty(
    prompt.resumeSession,
    workflow.resumeSession,
    defaults.resumeSession
  );
  const mcpServers = selectExecutionProperty(
    prompt.mcpServers,
    workflow.mcpServers,
    defaults.mcpServers ?? []
  );
  const ctrlyokeMcpModeIsSkill =
    defaults.ctrlyokeMcpMode === CTRLYOKE_MCP_MODES.SKILL;
  // In skill mode the built-in skills stand in for the server, so attach
  // only the ones whose tools survived the step's denials — an unfiltered pair
  // spends prompt budget documenting tools the step cannot call.
  const ctrlyokeFamilies = ctrlYokeToolFamilies({
    mcpServers: mcpServers.value,
  });
  const resolvedSkills =
    ctrlyokeMcpModeIsSkill && ctrlyokeFamilies.any
      ? [
          ...new Set([
            ...(skills.value ?? []),
            ...(ctrlyokeFamilies.workflow ? [MCP_SKILL_NAMES.TOOLS] : []),
            ...(ctrlyokeFamilies.coordination
              ? [MCP_SKILL_NAMES.COORDINATION]
              : []),
          ]),
        ]
      : skills.value;
  const hooks = resolveHooks(prompt, workflow, defaults);
  const sessionId = resolveSessionId(prompt, workflow, defaults);
  const unresolvedConditions: ResolvedProperties["unresolvedConditions"] = {};
  const resolveCondition = <Site extends ConditionField>(
    site: Site,
    promptValue:
      | ResolvedConditionByUseSite[Site]
      | ConditionPresetReference
      | null
      | undefined,
    workflowValue:
      | ResolvedConditionByUseSite[Site]
      | ConditionPresetReference
      | null
      | undefined,
    defaultValue: ResolvedConditionByUseSite[Site] | null | undefined
  ) => {
    const { value, source } = resolveNullable(
      promptValue,
      workflowValue,
      defaultValue
    );
    if (value && "use" in value) {
      const result = resolveAuthoredCondition(workflow, value, site, {
        ...context,
        defaultMaxRetries:
          defaults.defaultMaxRetries ?? defaults.endCondition?.maxRetries,
      });
      if (!result.resolved) unresolvedConditions[site] = result;
      return { value: result.resolved ? result.value : undefined, source };
    }
    return { value, source };
  };
  const endCondition = resolveCondition(
    CONDITION_USE_SITES.END_CONDITION,
    prompt.endCondition,
    workflow.endCondition,
    defaults.endCondition
  );
  const preCondition = resolveCondition(
    CONDITION_USE_SITES.PRE_CONDITION,
    prompt.preCondition,
    workflow.preCondition,
    defaults.preCondition
  );
  const priorContext = selectExecutionProperty(
    prompt.priorContext,
    workflow.priorContext,
    defaults.priorContext
  );
  const priorContextDetail = selectExecutionProperty(
    prompt.priorContextDetail,
    workflow.priorContextDetail,
    PRIOR_CONTEXT_DETAILS.FULL
  );
  const additionalArgs = resolveAdditionalArgs(
    prompt,
    workflow,
    defaults,
    harness.value,
    inheritsHarnessScoped
  );
  const toolPermissions = resolveToolPermissions(prompt, workflow, defaults);
  const errorBehavior = resolveNullable(
    prompt.errorBehavior,
    workflow.errorBehavior,
    defaults.errorBehavior
  );
  const sandbox = selectExecutionProperty(
    prompt.sandbox,
    workflow.sandbox,
    defaults.sandbox
  );
  const sandboxMode = selectExecutionProperty(
    prompt.sandboxMode,
    workflow.sandboxMode,
    defaults.sandboxMode ?? DEFAULT_SANDBOX_MODE
  );
  const reasoningEffort = selectExecutionProperty(
    prompt.reasoningEffort,
    // Harness-scoped like the model: levels belong to the harness they were
    // picked for, so a step on another harness uses that harness's default.
    inheritsHarnessScoped ? workflow.reasoningEffort : undefined,
    defaults.reasoningEffortByHarness?.[harness.value] ?? null
  );

  const resolvedExecutionMode = context.hostCanProvidePty
    ? executionMode.value
    : EXECUTION_MODES.HEADLESS;
  const resolvedPriorContext =
    priorContext.source === RESOLUTION_SOURCES.DEFAULTS &&
    priorContext.value === PRIOR_CONTEXT_KEYWORDS.NONE
      ? undefined
      : priorContext.value;

  const properties: ResolvedProperties = {
    harness: harness.value,
    model: model.value,
    executionMode: resolvedExecutionMode,
    agent: agent.value,
    skills: resolvedSkills,
    secrets: secrets.value,
    resumeSession: resumeSession.value,
    mcpServers: mcpServers.value,
    hooks: hooks.value,
    sessionId: sessionId.value,
    endCondition: endCondition.value,
    preCondition: preCondition.value,
    ...(Object.keys(unresolvedConditions).length
      ? { unresolvedConditions }
      : {}),
    priorContext: resolvedPriorContext,
    priorContextDetail: priorContextDetail.value,
    additionalArgs: additionalArgs.value,
    toolPermissions: toolPermissions.value,
    errorBehavior: errorBehavior.value,
    sandbox: sandbox.value,
    sandboxMode: sandboxMode.value,
    reasoningEffort: reasoningEffort.value,
  };
  if (ctrlyokeMcpModeIsSkill) {
    properties.ctrlyokeMcpMode = defaults.ctrlyokeMcpMode;
  }

  return {
    properties,
    hookOrigins: hooks.origins,
    sources: {
      harness: harness.source,
      model: model.source,
      executionMode: executionMode.source,
      agent: agent.source,
      skills: skills.source,
      secrets: secrets.source,
      resumeSession: resumeSession.source,
      mcpServers: mcpServers.source,
      hooks: hooks.source,
      sessionId: sessionId.source,
      endCondition: endCondition.source,
      preCondition: preCondition.source,
      priorContext: priorContext.source,
      priorContextDetail: priorContextDetail.source,
      additionalArgs: additionalArgs.source,
      toolPermissions: toolPermissions.source,
      errorBehavior: errorBehavior.source,
      sandbox: sandbox.source,
      sandboxMode: sandboxMode.source,
      reasoningEffort: reasoningEffort.source,
    },
  };
}
