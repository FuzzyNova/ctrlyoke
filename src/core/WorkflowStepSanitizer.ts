import { carryResolvedWorkflow } from "./ResolvedWorkflowSnapshot";
import { isRecord } from "../utils/JsonTypeGuards";
import {
  INLINE_BOUNDARY_KINDS,
  stripRunOnlyStepContent,
  visitInlineDefinitionBoundaries,
  type InlineBoundaryKind,
} from "../utils/InlineWorkflowDefinitionWalker";
import {
  STEP_TYPES,
  BULK_EDITABLE_PROMPT_STEP_KEYS,
  PRIOR_CONTEXT_DETAILS,
  CONDITION_ACTIONS,
  COMPARE_SOURCES,
  type ScriptOperator,
  EXECUTION_MODES,
  type ExecutionMode,
  PROMPT_PROPERTIES,
  SUB_WORKFLOW_STEP_COPY_FIELDS,
  WORKFLOW_PROPERTY_KEYS,
  isSandboxMode,
  isReasoningEffortValue,
  isSandboxRequest,
} from "../types/DashboardConstants";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../utils/PersistedSchemaGuard";
import {
  EXECUTION_PROPERTY_KEYS,
  assertNever,
  getStepType,
  isScriptStep,
  isScriptStepReference,
  isParentPriorContext,
  isPreviousStepsPriorContext,
  isPriorContextRunSource,
  describeInvalidInlineSubWorkflowDefinition,
  isInlineSubWorkflowDefinition,
  isMultiStepInlineDefinition,
  type InlineSubWorkflowDefinition,
  type ErrorBehavior,
  type ConditionPresetReference,
  type EndCondition,
  type HarnessId,
  type McpServerConfig,
  type PreCondition,
  type PresetLink,
  type PriorContext,
  type PromptStep,
  type ScriptStep,
  type ScriptStepReference,
  type AuthoredScriptStep,
  type ScriptStepAction,
  type SubWorkflowStep,
  type ToolPermissionsOverride,
  type UserHookConfig,
  type WorkingFile,
  type WorktreeConfig,
  type WorkflowStep,
  type ParallelGroupDefinition,
} from "../types/CtrlYokeTypes";
import type { WorkflowDefinitionSnapshot } from "../types/WorkflowTimelineTypes";
import {
  expandStepPresetReferences,
  isLinkedStep,
  isStepPresetReference,
  linkFingerprint,
  stripStepPresetLinkMarkers,
  unlinkStepPresetSteps,
} from "../types/StepPresetLinks";
import { collapseLinkedStepsLogged } from "../types/LinkedStepWrites";
import { normalizeParallelGroupTopology } from "./ParallelGroupTopology";

const BULK_EDITABLE_DISPLAY_STEP_KEYS = ["enabled", "color"] as const;

function isScriptStepAction(value: unknown): value is ScriptStepAction {
  return (
    value === CONDITION_ACTIONS.CONTINUE ||
    value === CONDITION_ACTIONS.STOP_WORKFLOW
  );
}

/** Reject property patches unsupported by any selected step kind. */
export function assertBulkWorkflowStepUpdateAllowed(
  step: WorkflowStep,
  index: number,
  properties: Record<string, unknown>,
  clearProperties?: string[]
): void {
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  ) {
    throw new Error("Step properties must be an object");
  }
  const stepType = getStepType(step);
  const allowedKeys = new Set<string>(
    (() => {
      switch (stepType) {
        case STEP_TYPES.SCRIPT:
          return BULK_EDITABLE_DISPLAY_STEP_KEYS;
        case STEP_TYPES.PROMPT:
          return BULK_EDITABLE_PROMPT_STEP_KEYS;
        case STEP_TYPES.WORKFLOW:
          return BULK_EDITABLE_DISPLAY_STEP_KEYS;
        default:
          return assertNever(stepType);
      }
    })()
  );
  for (const key of [...Object.keys(properties), ...(clearProperties ?? [])]) {
    if (!allowedKeys.has(key)) {
      throw new Error(
        `Cannot bulk update ${key} on ${stepType} step ${index + 1}`
      );
    }
  }
}

/**
 * Empty-string agent selections are used by settings/UI controls to represent
 * "None", but persisted workflow definitions require an explicit null.
 */
export function normalizeAgentSelection(agent: string | null): string | null {
  return agent === "" ? null : agent;
}

/**
 * Removes per-step `_runtime` (session/response/attempt metadata) and a file
 * wrapper's `resolvedWorkflow` snapshot from every step, and from every
 * boundary inside an inline definition. Used wherever a definition must be
 * recorded or seeded independent of what has already executed, such as
 * timeline snapshots, copied steps and the seeding of a new run.
 */
export function stripStepRuntime(steps: WorkflowStep[]): WorkflowStep[] {
  return steps.map((step) => stripRunOnlyStepContent(step));
}

/**
 * Builds the execution-relevant definition snapshot committed to the timeline
 * before a definition revision's first output (`DEFINITION_REVISION_COMMITTED`).
 * Strips per-step `_runtime` — the snapshot records what will execute, not what already has.
 */
export function buildDefinitionSnapshot(
  workflowName: string,
  steps: WorkflowStep[],
  rewindBoundary?: number,
  finalStep?: WorkflowStep,
  worktree?: WorktreeConfig,
  parallelGroups?: ParallelGroupDefinition[]
): WorkflowDefinitionSnapshot {
  const topology = normalizeParallelGroupTopology({
    steps,
    parallelGroups,
  });
  return {
    workflowName,
    // The marker is in-memory only; the snapshot is what will execute.
    steps: stripStepRuntime(stripStepPresetLinkMarkers(topology.steps)),
    ...(topology.parallelGroups.length > 0
      ? { parallelGroups: topology.parallelGroups }
      : {}),
    ...(worktree !== undefined ? { worktree } : {}),
    ...(finalStep
      ? {
          finalStep: stripStepRuntime(
            stripStepPresetLinkMarkers([finalStep])
          )[0],
        }
      : {}),
    ...(rewindBoundary !== undefined ? { rewindBoundary } : {}),
  };
}

/**
 * Top-level properties an authored workflow keeps when a working file is
 * stripped down to one (`originalFile`, `workflowName`, `startedAt`, `_runtime`
 * and the other working-file-only fields are dropped).
 */
const AUTHORED_WORKFLOW_FIELDS = [
  "_templateMeta",
  PROMPT_PROPERTIES.PROMPT,
  PROMPT_PROPERTIES.STEPS,
  PROMPT_PROPERTIES.FINAL_STEP,
  PROMPT_PROPERTIES.VARS,
  PROMPT_PROPERTIES.CONDITIONS,
  PROMPT_PROPERTIES.WORKTREE_PRESETS,
  PROMPT_PROPERTIES.STEP_PRESETS,
  ...WORKFLOW_PROPERTY_KEYS,
] as const;

/**
 * Per-step properties an authored workflow keeps (prompt and script steps;
 * fields absent from a step are skipped). Anything missing from this list is
 * silently dropped on save.
 */
const AUTHORED_STEP_FIELDS = [
  PROMPT_PROPERTIES.NAME,
  PROMPT_PROPERTIES.ENABLED,
  PROMPT_PROPERTIES.COLOR,
  PROMPT_PROPERTIES.STEP_TYPE,
  PROMPT_PROPERTIES.PROMPT,
  PROMPT_PROPERTIES.SCRIPT,
  PROMPT_PROPERTIES.USE,
  PROMPT_PROPERTIES.PRESET,
  PROMPT_PROPERTIES.PARAMS,
  PROMPT_PROPERTIES.MCP_LITERAL_ENV_KEYS,
  PROMPT_PROPERTIES.WORKFLOW_REF,
  PROMPT_PROPERTIES.ENV,
  PROMPT_PROPERTIES.TIMEOUT,
  PROMPT_PROPERTIES.ON_PASS,
  PROMPT_PROPERTIES.ON_FAIL,
  PROMPT_PROPERTIES.COMPARE_SOURCE,
  PROMPT_PROPERTIES.OPERATOR,
  PROMPT_PROPERTIES.EXPECTED,
  PROMPT_PROPERTIES.IGNORE_CASE,
  PROMPT_PROPERTIES.SHELL,
  PROMPT_PROPERTIES.SANDBOX,
  PROMPT_PROPERTIES.SANDBOX_MODE,
  ...SUB_WORKFLOW_STEP_COPY_FIELDS,
  ...EXECUTION_PROPERTY_KEYS,
] as const;

/**
 * Keys an inline definition keeps beyond a step's own when it is a single
 * step: the workflow-only keys its schema arm admits.
 */
const INLINE_SINGLE_STEP_EXTRA_FIELDS = [
  PROMPT_PROPERTIES.WORKTREE,
  PROMPT_PROPERTIES.VARS,
  PROMPT_PROPERTIES.MAX_STEPS,
  PROMPT_PROPERTIES.USAGE_GUARD,
  PROMPT_PROPERTIES.CONDITIONS,
  PROMPT_PROPERTIES.WORKTREE_PRESETS,
  PROMPT_PROPERTIES.STEP_PRESETS,
] as const;

/**
 * Keys a multi-step inline definition keeps: an authored root minus what
 * belongs to the enclosing file (`schemaVersion`, `trustedExternalRoots`, the
 * template metadata). Unlike a file root, an inline one carries its own
 * `name`, which labels the child run.
 */
const INLINE_MULTI_STEP_FIELDS: ReadonlySet<string> = new Set([
  PROMPT_PROPERTIES.NAME,
  PROMPT_PROPERTIES.STEPS,
  PROMPT_PROPERTIES.FINAL_STEP,
  PROMPT_PROPERTIES.CONDITIONS,
  PROMPT_PROPERTIES.WORKTREE_PRESETS,
  PROMPT_PROPERTIES.STEP_PRESETS,
  ...WORKFLOW_PROPERTY_KEYS.filter(
    (key) => key !== PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS
  ),
]);

const INLINE_SINGLE_STEP_FIELDS: ReadonlySet<string> = new Set([
  ...AUTHORED_STEP_FIELDS,
  ...INLINE_SINGLE_STEP_EXTRA_FIELDS,
]);

const AUTHORED_PARALLEL_GROUP_FIELDS: ReadonlySet<string> = new Set([
  PROMPT_PROPERTIES.PARALLEL,
  PROMPT_PROPERTIES.FAIL_FAST,
]);

const AUTHORED_STEP_FIELD_SET: ReadonlySet<string> = new Set(
  AUTHORED_STEP_FIELDS
);

function authoredFieldsAt(
  node: Record<string, unknown>,
  kind: InlineBoundaryKind
): ReadonlySet<string> {
  if (Array.isArray(node[PROMPT_PROPERTIES.PARALLEL])) {
    return AUTHORED_PARALLEL_GROUP_FIELDS;
  }
  if (kind === INLINE_BOUNDARY_KINDS.STEP) return AUTHORED_STEP_FIELD_SET;
  return isMultiStepInlineDefinition(node as InlineSubWorkflowDefinition)
    ? INLINE_MULTI_STEP_FIELDS
    : INLINE_SINGLE_STEP_FIELDS;
}

/**
 * An inline definition reduced to authored content at every definition and
 * step boundary inside it, by the same allow-lists top-level steps use (so a
 * nested step never keeps `_runtime` or view-only fields) and without the
 * root-only metadata of a file. Anything that is not an object, such as a
 * workflow file path, is returned unchanged.
 */
export function copyAuthoredInlineDefinition<T>(definition: T): T {
  if (!isRecord(definition)) return definition;
  const clone = structuredClone(definition);
  visitInlineDefinitionBoundaries(clone, "", ({ node, kind }) => {
    const allowed = authoredFieldsAt(node, kind);
    for (const key of Object.keys(node)) {
      if (!allowed.has(key)) delete node[key];
    }
  });
  return clone;
}

/** A step's authored fields, with its inline definition reduced likewise. */
function copyAuthoredStepFields(
  step: Record<string, unknown>
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const field of AUTHORED_STEP_FIELDS) {
    if (field in step) clean[field] = step[field];
  }
  if (isRecord(clean[PROMPT_PROPERTIES.WORKFLOW_REF])) {
    clean[PROMPT_PROPERTIES.WORKFLOW_REF] = copyAuthoredInlineDefinition(
      clean[PROMPT_PROPERTIES.WORKFLOW_REF]
    );
  }
  return clean;
}

/**
 * Strip a working file down to a durable, authored workflow: only
 * `AUTHORED_WORKFLOW_FIELDS`/`AUTHORED_STEP_FIELDS` survive, and parallel
 * groups fold back into `parallel:` blocks. Shared by Save As, save as
 * template, run bundle export, inline write-back and file snapshots. This is
 * the authored write boundary for linked steps: an unchanged one is written as
 * its `{ preset, … }` reference and an edited one in full
 * (`collapseLinkedSteps`), before the allow-lists drop the marker.
 * @param workflowName The lineage descriptor's name, written as the root
 *   `name`. Working files never hold it, so callers that want it in the
 *   authored file pass it here; save as template omits it, because a
 *   template's workflows are named in the template dialog.
 */
export function buildAuthoredWorkflow(
  source: Record<string, any>,
  workflowName?: string
): Record<string, unknown> {
  const workingFile = collapseLinkedStepsLogged(source, "Save");
  const clean: Record<string, unknown> = {
    schemaVersion:
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.WORKFLOW_DEFINITION],
    ...(workflowName?.trim()
      ? { [PROMPT_PROPERTIES.NAME]: workflowName.trim() }
      : {}),
  };

  for (const field of AUTHORED_WORKFLOW_FIELDS) {
    if (
      field in workingFile &&
      field !== PROMPT_PROPERTIES.STEPS &&
      field !== PROMPT_PROPERTIES.FINAL_STEP
    ) {
      clean[field] = workingFile[field];
    }
  }

  if (workingFile.finalStep && typeof workingFile.finalStep === "object") {
    clean.finalStep = copyAuthoredStepFields(workingFile.finalStep);
  }

  if (Array.isArray(workingFile.steps)) {
    const cleanSteps = workingFile.steps.map((step: Record<string, unknown>) =>
      copyAuthoredStepFields(step)
    );
    const topology = normalizeParallelGroupTopology({
      steps: workingFile.steps,
      parallelGroups: workingFile.parallelGroups,
    });
    const groupsByStart = new Map(
      topology.parallelGroups.map((group) => [group.startIndex, group])
    );
    const authoredSteps: Record<string, unknown>[] = [];

    for (let index = 0; index < cleanSteps.length;) {
      const group = groupsByStart.get(index);
      if (!group) {
        authoredSteps.push(cleanSteps[index]);
        index++;
        continue;
      }

      authoredSteps.push({
        parallel: cleanSteps.slice(group.startIndex, group.endIndex + 1),
        failFast: group.failFast,
      });
      index = group.endIndex + 1;
    }
    clean.steps = authoredSteps;
  } else if (workingFile.prompt !== undefined) {
    clean.prompt = workingFile.prompt;
  }

  return clean;
}

/**
 * Removes webview-only fields before core queue state is persisted.
 *
 * Step status is projected from queue results and per-step _runtime.completedAt;
 * keeping a copied webview status on the prompt itself makes working files
 * disagree with runtime metadata after rewind/start-position changes.
 */
export function stripViewOnlyWorkflowStepFields(
  step: WorkflowStep
): WorkflowStep {
  const {
    status: _status,
    details: _details,
    ...persistableStep
  } = step as WorkflowStep & {
    status?: unknown;
    details?: unknown;
  };
  return persistableStep as WorkflowStep;
}

/**
 * Drops response values from a working-file step without interpreting them.
 * Pre-release cutover deliberately does not migrate or fall back to these
 * obsolete duplicate fields; events.jsonl is the only durable response record.
 */
function stripTimelineDuplicatedRuntimeOutput(
  step: WorkflowStep
): WorkflowStep {
  if (!step._runtime) {
    return step;
  }
  const {
    responseText: _responseText,
    scriptOutput: _scriptOutput,
    ...runtime
  } = step._runtime as typeof step._runtime & {
    responseText?: unknown;
    scriptOutput?: unknown;
  };
  return { ...step, _runtime: runtime } as WorkflowStep;
}

/** Apply the response-source cutover at every working-file read/write boundary. */
export function stripTimelineDuplicatedWorkingFileOutput(
  workingFile: WorkingFile
): WorkingFile {
  const finalRuntime = workingFile._runtime?.finalStep;
  const { responseTexts: _responseTexts, ...finalStepRuntime } =
    (finalRuntime ?? {}) as typeof finalRuntime & { responseTexts?: unknown };
  return {
    ...workingFile,
    ...(workingFile.steps
      ? { steps: workingFile.steps.map(stripTimelineDuplicatedRuntimeOutput) }
      : {}),
    ...(workingFile.finalStep
      ? {
          finalStep: stripTimelineDuplicatedRuntimeOutput(
            workingFile.finalStep
          ),
        }
      : {}),
    ...(workingFile._runtime
      ? {
          _runtime: {
            ...workingFile._runtime,
            ...(finalRuntime ? { finalStep: finalStepRuntime } : {}),
          },
        }
      : {}),
  };
}

function cloneStringArray(value: unknown): string[] | undefined {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    return undefined;
  }
  return [...value];
}

function cloneStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const entries = Object.entries(value);
  if (!entries.every(([, entryValue]) => typeof entryValue === "string")) {
    return undefined;
  }

  return Object.fromEntries(entries) as Record<string, string>;
}

function cloneMcpServerConfig(value: unknown): McpServerConfig | undefined {
  if (!isRecord(value) || typeof value.id !== "string") {
    return undefined;
  }

  const args = cloneStringArray(value.args);
  const env = cloneStringRecord(value.env);
  const autoApprove =
    value.autoApprove === true ||
    (Array.isArray(value.autoApprove) &&
      value.autoApprove.every((item) => typeof item === "string"))
      ? value.autoApprove
      : undefined;
  const headers = cloneStringRecord(value.headers);
  const deniedTools = cloneStringArray(value.deniedTools);

  return {
    id: value.id,
    ...(typeof value.description === "string" && {
      description: value.description,
    }),
    ...(typeof value.command === "string" && { command: value.command }),
    ...(args && { args }),
    ...(env && { env }),
    ...(autoApprove !== undefined && { autoApprove }),
    ...(typeof value.url === "string" && { url: value.url }),
    ...(typeof value.transport === "string" && {
      transport: value.transport as "streamable-http" | "sse",
    }),
    ...(headers && { headers }),
    ...(deniedTools && { deniedTools }),
  };
}

function cloneMcpServers(
  value: unknown
): (string | McpServerConfig)[] | null | undefined {
  if (value === null) {
    return null;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }

  const cloned = value.map((item) => {
    if (typeof item === "string") {
      return item;
    }
    return cloneMcpServerConfig(item);
  });

  return cloned.every((item) => item !== undefined)
    ? (cloned as Array<string | McpServerConfig>)
    : undefined;
}

function cloneHooks(value: unknown): UserHookConfig[] | null | undefined {
  if (value === null) {
    return null;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }

  const hooks = value.map((item) => {
    if (!isRecord(item)) {
      return undefined;
    }

    const env = cloneStringRecord(item.env);
    return typeof item.event === "string" && typeof item.command === "string"
      ? {
          event: item.event as UserHookConfig["event"],
          command: item.command,
          ...(env && { env }),
          ...(typeof item.timeoutSec === "number" && {
            timeoutSec: item.timeoutSec,
          }),
        }
      : undefined;
  });

  return hooks.every((item) => item !== undefined)
    ? (hooks as UserHookConfig[])
    : undefined;
}

function cloneToolPermissions(
  value: unknown
): ToolPermissionsOverride | null | undefined {
  if (value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }

  const allowedTools = cloneStringArray(value.allowedTools);
  const deniedTools = cloneStringArray(value.deniedTools);

  return {
    ...(typeof value.mode === "string" && {
      mode: value.mode as ToolPermissionsOverride["mode"],
    }),
    ...(allowedTools && { allowedTools }),
    ...(deniedTools && { deniedTools }),
  };
}

function clonePriorContext(value: unknown): PriorContext | undefined {
  if (typeof value === "string") {
    return value as PriorContext;
  }
  if (isPriorContextRunSource(value)) {
    return {
      workflow: value.workflow,
      ...(value.run !== undefined && { run: value.run }),
    };
  }
  if (isParentPriorContext(value)) {
    const { parent } = value;
    return {
      parent: Array.isArray(parent)
        ? [...parent]
        : isPreviousStepsPriorContext(parent)
          ? { previous: parent.previous }
          : parent,
    };
  }
  if (
    Array.isArray(value) &&
    value.every((item) => typeof item === "number" && Number.isFinite(item))
  ) {
    return [...value];
  }
  if (
    isRecord(value) &&
    typeof value.previous === "number" &&
    Number.isInteger(value.previous) &&
    value.previous >= 1
  ) {
    return { previous: value.previous };
  }
  return undefined;
}

function cloneScriptShell(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function cloneConditionReference(
  value: unknown
): ConditionPresetReference | undefined {
  if (!isRecord(value) || typeof value.use !== "string") return undefined;
  const params = cloneStringRecord(value.params);
  return {
    use: value.use,
    ...(params && { params }),
    ...(typeof value.retryPrompt === "string" && {
      retryPrompt: value.retryPrompt,
    }),
    ...(typeof value.passRetryPrompt === "string" && {
      passRetryPrompt: value.passRetryPrompt,
    }),
    ...((typeof value.maxRetries === "number" ||
      typeof value.maxRetries === "string") && {
      maxRetries: value.maxRetries as number,
    }),
  };
}

function cloneEndCondition(value: unknown): PromptStep["endCondition"] {
  if (value === null) {
    return null;
  }
  if (!isRecord(value) || typeof value.script !== "string") {
    return cloneConditionReference(value);
  }

  const env = cloneStringRecord(value.env);
  const shell = cloneScriptShell(value.shell);
  const mcpLiteralEnvKeys = cloneStringArray(value.mcpLiteralEnvKeys);
  return {
    script: value.script,
    ...(env && { env }),
    ...(mcpLiteralEnvKeys && { mcpLiteralEnvKeys }),
    ...(shell !== undefined && { shell }),
    ...(typeof value.compareSource === "string" && {
      compareSource: value.compareSource as EndCondition["compareSource"],
    }),
    ...(typeof value.operator === "string" && {
      operator: value.operator as EndCondition["operator"],
    }),
    ...((typeof value.expected === "string" ||
      typeof value.expected === "number") && { expected: value.expected }),
    ...(typeof value.ignoreCase === "boolean" && {
      ignoreCase: value.ignoreCase,
    }),
    ...(typeof value.timeoutSec === "number" && {
      timeoutSec: value.timeoutSec,
    }),
    ...(typeof value.maxRetries === "number" && {
      maxRetries: value.maxRetries,
    }),
    ...(typeof value.retryPrompt === "string" && {
      retryPrompt: value.retryPrompt,
    }),
    ...(typeof value.passRetryPrompt === "string" && {
      passRetryPrompt: value.passRetryPrompt,
    }),
    ...(typeof value.resumeSessionOnRetry === "boolean" && {
      resumeSessionOnRetry: value.resumeSessionOnRetry,
    }),
    ...(typeof value.onPass === "string" && {
      onPass: value.onPass as EndCondition["onPass"],
    }),
    ...(typeof value.onFail === "string" && {
      onFail: value.onFail as EndCondition["onFail"],
    }),
  };
}

function clonePreCondition(value: unknown): PromptStep["preCondition"] {
  if (value === null) {
    return null;
  }
  if (!isRecord(value) || typeof value.script !== "string") {
    return cloneConditionReference(value);
  }

  const env = cloneStringRecord(value.env);
  const shell = cloneScriptShell(value.shell);
  const mcpLiteralEnvKeys = cloneStringArray(value.mcpLiteralEnvKeys);
  return {
    script: value.script,
    ...(env && { env }),
    ...(mcpLiteralEnvKeys && { mcpLiteralEnvKeys }),
    ...(shell !== undefined && { shell }),
    ...(typeof value.compareSource === "string" && {
      compareSource: value.compareSource as PreCondition["compareSource"],
    }),
    ...(typeof value.operator === "string" && {
      operator: value.operator as PreCondition["operator"],
    }),
    ...((typeof value.expected === "string" ||
      typeof value.expected === "number") && { expected: value.expected }),
    ...(typeof value.ignoreCase === "boolean" && {
      ignoreCase: value.ignoreCase,
    }),
    ...(typeof value.timeoutSec === "number" && {
      timeoutSec: value.timeoutSec,
    }),
    ...(typeof value.onPass === "string" && {
      onPass: value.onPass as PreCondition["onPass"],
    }),
    ...(typeof value.onFail === "string" && {
      onFail: value.onFail as PreCondition["onFail"],
    }),
  };
}

function cloneErrorBehavior(value: unknown): ErrorBehavior | null | undefined {
  if (value === null) {
    return null;
  }
  if (!isRecord(value) || typeof value.onError !== "string") {
    return undefined;
  }

  return {
    onError: value.onError as ErrorBehavior["onError"],
    ...(typeof value.maxRetries === "number" && {
      maxRetries: value.maxRetries,
    }),
    ...(typeof value.retryDelaySec === "number" && {
      retryDelaySec: value.retryDelaySec,
    }),
  };
}

function buildClipboardExecutionProperties(
  step: Record<string, unknown>
): Partial<PromptStep> {
  const skills = cloneStringArray(step.skills);
  const secrets = cloneStringArray(step.secrets);
  const mcpServers = cloneMcpServers(step.mcpServers);
  const hooks = cloneHooks(step.hooks);
  const endCondition = cloneEndCondition(step.endCondition);
  const preCondition = clonePreCondition(step.preCondition);
  const errorBehavior = cloneErrorBehavior(step.errorBehavior);
  const priorContext = clonePriorContext(step.priorContext);
  const toolPermissions = cloneToolPermissions(step.toolPermissions);

  return {
    ...(typeof step.harness === "string" && {
      harness: step.harness as PromptStep["harness"],
    }),
    ...(typeof step.model === "string" && { model: step.model }),
    ...((step.executionMode === EXECUTION_MODES.INTERACTIVE ||
      step.executionMode === EXECUTION_MODES.HEADLESS) && {
      executionMode: step.executionMode,
    }),
    ...((typeof step.agent === "string" || step.agent === null) && {
      agent: normalizeAgentSelection(step.agent),
    }),
    ...((skills !== undefined || step.skills === null) && {
      skills: skills ?? null,
    }),
    ...((secrets !== undefined || step.secrets === null) && {
      secrets: secrets ?? null,
    }),
    ...(typeof step.resumeSession === "boolean" && {
      resumeSession: step.resumeSession,
    }),
    ...((typeof step.sessionId === "string" ||
      typeof step.sessionId === "number") && {
      sessionId: step.sessionId,
    }),
    ...((mcpServers !== undefined || step.mcpServers === null) && {
      mcpServers,
    }),
    ...((hooks !== undefined || step.hooks === null) && { hooks }),
    ...((endCondition !== undefined || step.endCondition === null) && {
      endCondition,
    }),
    ...((preCondition !== undefined || step.preCondition === null) && {
      preCondition,
    }),
    ...((errorBehavior !== undefined || step.errorBehavior === null) && {
      errorBehavior,
    }),
    ...(priorContext !== undefined && { priorContext }),
    ...((typeof step.additionalArgs === "string" ||
      step.additionalArgs === null) && {
      additionalArgs: step.additionalArgs,
    }),
    ...((toolPermissions !== undefined || step.toolPermissions === null) && {
      toolPermissions,
    }),
    ...(isSandboxRequest(step.sandbox) && { sandbox: step.sandbox }),
    ...(isSandboxMode(step.sandboxMode) && { sandboxMode: step.sandboxMode }),
    ...(isReasoningEffortValue(step.reasoningEffort) && {
      reasoningEffort: step.reasoningEffort,
    }),
  };
}

/**
 * A step arriving from outside (a paste, an insert message) reduced to its
 * authored fields. A step that arrives linked to a step preset keeps a marker
 * recomputed from the sanitized content, never the sender's: the receiving
 * definition checks it (`adoptLinkedSteps`) and detaches it unless its preset
 * of that name expands to the same content. A reference-form clipboard step
 * (`{ preset, params, expanded }`, see {@link serializeWorkflowStepForClipboard})
 * is read the same way.
 */
export function sanitizeClipboardWorkflowStep(step: unknown): WorkflowStep {
  if (!isRecord(step)) {
    throw new Error("Clipboard step must be a JSON object");
  }
  if (isStepPresetReference(step)) return sanitizeClipboardReference(step);
  const sanitized = sanitizeClipboardStepContent(step);
  return isLinkedStep(step) && step.presetLink.unresolved === undefined
    ? relinkClipboardStep(sanitized, step.presetLink)
    : sanitized;
}

/** A sanitized step carrying a marker for `link`, fingerprinted on its own content. */
function relinkClipboardStep(
  sanitized: WorkflowStep,
  link: Pick<PresetLink, "preset" | "params" | "inherited">
): WorkflowStep {
  const params = cloneStringRecord(link.params);
  const marker: PresetLink = {
    preset: link.preset,
    ...(params && Object.keys(params).length > 0 ? { params } : {}),
    fingerprint: linkFingerprint(sanitized),
    ...(isRecord(link.inherited)
      ? { inherited: structuredClone(link.inherited) }
      : {}),
  };
  return { ...sanitized, presetLink: marker } as WorkflowStep;
}

/** The reference-form clipboard step: the reference plus the content it expanded to. */
function sanitizeClipboardReference(
  reference: Record<string, unknown> & { preset: string }
): WorkflowStep {
  const expanded = reference.expanded;
  if (!isRecord(expanded)) {
    throw new Error(
      `Clipboard step refers to step preset '${reference.preset}' without its content`
    );
  }
  const {
    presetLink: _marker,
    preset: _preset,
    expanded: _expanded,
    ...content
  } = { ...expanded, ...pickClipboardDisplay(reference) } as Record<
    string,
    unknown
  >;
  void _marker;
  void _preset;
  void _expanded;
  return relinkClipboardStep(sanitizeClipboardStepContent(content), {
    preset: reference.preset,
    params: reference.params as Record<string, string> | undefined,
    inherited: reference.inherited as PresetLink["inherited"],
  });
}

function pickClipboardDisplay(
  reference: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    [
      PROMPT_PROPERTIES.NAME,
      PROMPT_PROPERTIES.ENABLED,
      PROMPT_PROPERTIES.COLOR,
    ].flatMap((key) =>
      reference[key] !== undefined ? [[key, reference[key]]] : []
    )
  );
}

function sanitizeClipboardStepContent(
  step: Record<string, unknown>
): WorkflowStep {
  const commonFields = {
    ...(typeof step.name === "string" && { name: step.name }),
    ...(step.enabled === false && { enabled: false }),
    ...(typeof step.color === "string" && { color: step.color }),
  };

  const stepType = getStepType(step);
  if (stepType === STEP_TYPES.WORKFLOW) {
    if (
      !(typeof step.workflow === "string" && step.workflow.trim()) &&
      !isInlineSubWorkflowDefinition(step.workflow)
    ) {
      throw new Error(
        "Clipboard workflow step requires a path or inline definition"
      );
    }
    return {
      type: STEP_TYPES.WORKFLOW,
      workflow:
        typeof step.workflow === "string"
          ? step.workflow
          : unlinkStepPresetSteps(
              expandStepPresetReferences(
                structuredClone(step.workflow) as InlineSubWorkflowDefinition,
                { inlineRoot: true }
              ),
              { inlineRoot: true }
            ),
      ...commonFields,
      ...(isScriptStepAction(step.onFail) ? { onFail: step.onFail } : {}),
    } satisfies SubWorkflowStep;
  }

  if (stepType === STEP_TYPES.SCRIPT) {
    if (typeof step.use === "string" && step.script === undefined) {
      return buildScriptStepReference(step, step.name as string | undefined);
    }
    if (typeof step.script !== "string") {
      throw new Error("Clipboard script step is missing a script string");
    }

    const shell = cloneScriptShell(step.shell);
    const scriptStep: ScriptStep = {
      type: STEP_TYPES.SCRIPT,
      script: step.script,
      ...commonFields,
      ...(cloneStringRecord(step.env) && {
        env: cloneStringRecord(step.env),
      }),
      ...((cloneStringArray(step.secrets) !== undefined ||
        step.secrets === null) && {
        secrets: cloneStringArray(step.secrets) ?? null,
      }),
      ...((step.executionMode === EXECUTION_MODES.INTERACTIVE ||
        step.executionMode === EXECUTION_MODES.HEADLESS) && {
        executionMode: step.executionMode,
      }),
      ...(typeof step.timeoutSec === "number" && {
        timeoutSec: step.timeoutSec,
      }),
      ...(shell !== undefined && { shell }),
      ...(typeof step.compareSource === "string" && {
        compareSource: step.compareSource as ScriptStep["compareSource"],
      }),
      ...(typeof step.operator === "string" && {
        operator: step.operator as ScriptStep["operator"],
      }),
      ...((typeof step.expected === "string" ||
        typeof step.expected === "number") && { expected: step.expected }),
      ...(typeof step.ignoreCase === "boolean" && {
        ignoreCase: step.ignoreCase,
      }),
      ...((step.errorBehavior !== undefined || step.errorBehavior === null) && {
        errorBehavior: cloneErrorBehavior(step.errorBehavior),
      }),
      ...(typeof step.onPass === "string" && {
        onPass: step.onPass as ScriptStep["onPass"],
      }),
      ...(typeof step.onFail === "string" && {
        onFail: step.onFail as ScriptStep["onFail"],
      }),
    };

    return scriptStep;
  }

  if (step.type !== undefined && step.type !== STEP_TYPES.PROMPT) {
    throw new Error(`Unsupported clipboard step type: ${String(step.type)}`);
  }
  if (typeof step.prompt !== "string") {
    throw new Error("Clipboard prompt step is missing a prompt string");
  }

  const promptStep: PromptStep = {
    ...(step.type === STEP_TYPES.PROMPT && { type: STEP_TYPES.PROMPT }),
    prompt: step.prompt,
    ...commonFields,
    ...buildClipboardExecutionProperties(step),
  };

  return promptStep;
}

/**
 * What a copied step is written as. A step still linked to a step preset
 * (its content unchanged since the preset expanded) is written as its
 * reference, `{ preset, params, … }`, with the content it expanded to under
 * `expanded`: the reference is what a workflow defining that preset keeps,
 * and the content is what a workflow lacking it pastes, unlinked. Anything
 * else is written as a plain step.
 */
function buildClipboardWorkflowStep(
  step: WorkflowStep
): Record<string, unknown> {
  const sanitized = sanitizeClipboardWorkflowStep(step) as WorkflowStep & {
    presetLink?: PresetLink;
  };
  const { presetLink: link, ...content } = sanitized;
  // Only a step still matching what its preset expanded to is a reference.
  const unchanged =
    isLinkedStep(step) &&
    step.presetLink.unresolved === undefined &&
    linkFingerprint(step) === step.presetLink.fingerprint;
  if (!link || !unchanged) return content;
  const inherited = (link.inherited ?? {}) as Record<string, unknown>;
  const overrides = Object.fromEntries(
    [
      PROMPT_PROPERTIES.NAME,
      PROMPT_PROPERTIES.ENABLED,
      PROMPT_PROPERTIES.COLOR,
    ].flatMap((key) => {
      const value = (content as Record<string, unknown>)[key];
      return value !== undefined && value !== inherited[key]
        ? [[key, value]]
        : [];
    })
  );
  return {
    preset: link.preset,
    ...(link.params ? { params: link.params } : {}),
    ...overrides,
    ...(link.inherited ? { inherited: link.inherited } : {}),
    expanded: content,
  };
}

export function serializeWorkflowStepForClipboard(step: WorkflowStep): string {
  return JSON.stringify(buildClipboardWorkflowStep(step), null, 2);
}

export function parseClipboardWorkflowStep(text: string): WorkflowStep {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Clipboard does not contain valid JSON");
  }

  return sanitizeClipboardWorkflowStep(parsed);
}

/**
 * Produces `{ key: undefined }` entries for each key in clearProperties, which
 * when spread into a Partial<PromptStep> removes those fields from the stored prompt.
 * Shared by `WorkflowInstance`'s instance-bound edits and the addressed static
 * mutation path so both build identical step updates from the same dashboard payload.
 */
export function buildClearUpdates(
  clearProperties?: string[]
): Partial<PromptStep> {
  if (!clearProperties?.length) return {};
  return Object.fromEntries(
    clearProperties.map((key) => [key, undefined])
  ) as Partial<PromptStep>;
}

/** Script step fields that describe the step, not its check, so they survive a script/reference swap. */
const SCRIPT_STEP_OWN_FIELDS = [
  PROMPT_PROPERTIES.NAME,
  PROMPT_PROPERTIES.ENABLED,
  PROMPT_PROPERTIES.COLOR,
  PROMPT_PROPERTIES.EXECUTION_MODE,
  PROMPT_PROPERTIES.ERROR_BEHAVIOR,
  PROMPT_PROPERTIES.SECRETS,
] as const;

/**
 * The step a script/reference shape swap produces: the incoming check (the old
 * check fields, `use`, `params` and `mcpLiteralEnvKeys` stay behind) on top of
 * the existing step's own fields, with the edit's clears applied.
 */
function carryScriptStepFields(
  existingStep: WorkflowStep,
  incomingStep: Partial<WorkflowStep>,
  clearProperties?: string[]
): WorkflowStep {
  const existing = existingStep as unknown as Record<string, unknown>;
  const carried = Object.fromEntries(
    SCRIPT_STEP_OWN_FIELDS.filter((key) => existing[key] !== undefined).map(
      (key) => [key, existing[key]]
    )
  );
  const merged = {
    ...carried,
    type: STEP_TYPES.SCRIPT,
    ...incomingStep,
    ...buildClearUpdates(clearProperties),
  } as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined)
  ) as unknown as WorkflowStep;
}

/**
 * Apply an incoming step edit without losing properties the editor does not
 * enumerate. Same-kind script edits merge, same-kind prompt edits retain the
 * existing prompt merge behavior, and a real type change remains wholesale so
 * fields from the previous step kind cannot leak into the new definition.
 */
export function mergeWorkflowStepUpdate(
  existingStep: WorkflowStep,
  incomingStep: Partial<WorkflowStep>,
  clearProperties?: string[]
): WorkflowStep {
  const incomingType =
    incomingStep.type !== undefined
      ? incomingStep.type
      : Object.prototype.hasOwnProperty.call(incomingStep, "script")
        ? STEP_TYPES.SCRIPT
        : Object.prototype.hasOwnProperty.call(incomingStep, "prompt")
          ? STEP_TYPES.PROMPT
          : typeof (incomingStep as { use?: unknown }).use === "string"
            ? STEP_TYPES.SCRIPT
            : undefined;

  if (
    incomingType !== undefined &&
    getStepType(existingStep) !== incomingType
  ) {
    return carryResolvedWorkflow(existingStep, incomingStep as WorkflowStep);
  }

  // A script step switching between a full script and a preset reference is
  // a different shape: the check fields cannot ride along beside `use`.
  if (
    incomingType === STEP_TYPES.SCRIPT &&
    isScriptStep(existingStep) &&
    isScriptStepReference(existingStep) !==
      (typeof (incomingStep as { use?: unknown }).use === "string") &&
    (typeof (incomingStep as { use?: unknown }).use === "string" ||
      Object.prototype.hasOwnProperty.call(incomingStep, "script"))
  ) {
    return carryScriptStepFields(existingStep, incomingStep, clearProperties);
  }

  // The merge copies the old step's snapshot onto the result; it stays only
  // while the step still names the same file (design §2.6).
  return carryResolvedWorkflow(
    existingStep,
    refingerprintClaimedLink(
      dropStartedPresetLinkOnRelink(
        {
          ...existingStep,
          ...incomingStep,
          ...buildClearUpdates(clearProperties),
        } as WorkflowStep,
        incomingStep
      ),
      incomingStep
    )
  );
}

/**
 * A partial edit that claims a link (**Save as preset…** "Link this step"
 * sends only the marker over the stored step) was fingerprinted on the partial
 * content. Fingerprint the merged step instead, so `adoptLinkedSteps` judges
 * the content that will actually be stored.
 */
function refingerprintClaimedLink(
  merged: WorkflowStep,
  incomingStep: Partial<WorkflowStep>
): WorkflowStep {
  const claim = (incomingStep as { presetLink?: unknown }).presetLink;
  if (!isRecord(claim) || typeof claim.preset !== "string") return merged;
  if (typeof claim.unresolved === "string") return merged;
  const { presetLink: _claimed, ...content } = merged as WorkflowStep & {
    presetLink?: unknown;
  };
  void _claimed;
  return relinkClipboardStep(content as WorkflowStep, {
    preset: claim.preset,
    params: claim.params as PresetLink["params"],
    inherited: claim.inherited as PresetLink["inherited"],
  });
}

/**
 * An edit that links a step again (it carries a `presetLink` marker) replaces
 * what a frozen step recorded of its earlier link: `_runtime.presetLink` would
 * otherwise keep the step looking started, and so written in full.
 */
function dropStartedPresetLinkOnRelink(
  merged: WorkflowStep,
  incomingStep: Partial<WorkflowStep>
): WorkflowStep {
  const runtime = (merged as { _runtime?: Record<string, unknown> })._runtime;
  if (
    !isRecord((incomingStep as { presetLink?: unknown }).presetLink) ||
    !runtime ||
    runtime.presetLink === undefined
  ) {
    return merged;
  }
  const { presetLink: _frozen, ...rest } = runtime;
  void _frozen;
  return { ...merged, _runtime: rest } as WorkflowStep;
}

/**
 * The step a dashboard prompt/script edit produces at a slot: built from the
 * editor's payload, then merged over the step already there (if any). Shared by
 * the instance-bound edit and the inline-projection edit so both apply the
 * same rule.
 */
export function buildMergedStepEdit(
  existingStep: WorkflowStep | undefined,
  text: string,
  properties: unknown,
  promptName?: string,
  clearProperties?: string[]
): WorkflowStep {
  const incomingStep = buildWorkflowStepFromProperties(
    text,
    properties,
    promptName
  );
  return existingStep
    ? mergeWorkflowStepUpdate(existingStep, incomingStep, clearProperties)
    : incomingStep;
}

/**
 * The `finalStep` a dashboard final-step edit produces: merged over the
 * existing final step, or built fresh (with its clears applied) when there is
 * none. Shared by the instance-bound, run-addressed and inline-projection
 * edits.
 */
export function buildMergedFinalStepEdit(
  existingFinalStep: WorkflowStep | undefined,
  finalStep: WorkflowStep,
  clearProperties?: string[]
): WorkflowStep {
  const incomingStep = buildFinalStepUpdate(finalStep);
  return carryResolvedWorkflow(
    existingFinalStep,
    existingFinalStep
      ? mergeWorkflowStepUpdate(
          existingFinalStep,
          incomingStep,
          clearProperties
        )
      : ({
          ...incomingStep,
          ...buildClearUpdates(clearProperties),
        } as WorkflowStep)
  );
}

/** Normalize a dashboard final-step payload before applying the shared merge rule. */
export function buildFinalStepUpdate(finalStep: WorkflowStep): WorkflowStep {
  const finalStepType = getStepType(finalStep);
  const normalized = (() => {
    switch (finalStepType) {
      case STEP_TYPES.SCRIPT:
        return stripViewOnlyWorkflowStepFields(finalStep);
      case STEP_TYPES.PROMPT:
        return {
          prompt: (finalStep as PromptStep).prompt,
          ...(finalStep.name ? { name: finalStep.name } : {}),
          ...buildPromptStepProperties(finalStep),
        };
      case STEP_TYPES.WORKFLOW:
        return {
          type: STEP_TYPES.WORKFLOW,
          workflow: (finalStep as SubWorkflowStep).workflow,
          ...(finalStep.name ? { name: finalStep.name } : {}),
          ...(finalStep.enabled === false ? { enabled: false } : {}),
          ...(finalStep.color ? { color: finalStep.color } : {}),
          ...((finalStep as SubWorkflowStep).onFail
            ? { onFail: (finalStep as SubWorkflowStep).onFail }
            : {}),
        };
      default:
        return assertNever(finalStepType);
    }
  })() as WorkflowStep;

  // Final-step runtime metadata belongs to the disk head, not to an editor
  // payload. Same-kind merges preserve it from the existing step; type changes
  // intentionally start with a runtime-free replacement.
  return withClaimedPresetLink(
    stripStepRuntime([stripViewOnlyWorkflowStepFields(normalized)])[0],
    finalStep
  );
}

/**
 * Build a script step reference (`{ type: script, use, params? }`) from
 * authored or editor properties. Only the step fields may sit beside `use`;
 * check fields are dropped so a stale script never rides along.
 */
function buildScriptStepReference(
  props: Record<string, unknown>,
  name?: string
): ScriptStepReference {
  const params = cloneStringRecord(props.params);
  const secrets = cloneStringArray(props.secrets);
  const mcpLiteralEnvKeys = cloneStringArray(props.mcpLiteralEnvKeys);
  return {
    type: STEP_TYPES.SCRIPT,
    use: props.use as string,
    ...(params && { params }),
    ...(mcpLiteralEnvKeys && { mcpLiteralEnvKeys }),
    ...((props.executionMode === EXECUTION_MODES.INTERACTIVE ||
      props.executionMode === EXECUTION_MODES.HEADLESS) && {
      executionMode: props.executionMode as ExecutionMode,
    }),
    ...(name?.trim() ? { name: name.trim() } : {}),
    ...(typeof props.color === "string" && { color: props.color }),
    ...((secrets !== undefined || props.secrets === null) && {
      secrets: secrets ?? null,
    }),
    ...(props.enabled !== undefined && { enabled: props.enabled as boolean }),
    ...((props.errorBehavior !== undefined || props.errorBehavior === null) && {
      errorBehavior: cloneErrorBehavior(props.errorBehavior),
    }),
  };
}

/** Build a ScriptStep from properties sent in an EXECUTE_PROMPT / UPDATE_PROMPT message. */
export function buildScriptStepFromProperties(
  script: string,
  props: Record<string, unknown>,
  name?: string
): AuthoredScriptStep {
  if (typeof props.use === "string") {
    return buildScriptStepReference(props, name);
  }
  const secrets = cloneStringArray(props.secrets);

  return {
    type: STEP_TYPES.SCRIPT,
    script,
    ...(cloneStringRecord(props.env) && { env: cloneStringRecord(props.env) }),
    ...((props.executionMode === EXECUTION_MODES.INTERACTIVE ||
      props.executionMode === EXECUTION_MODES.HEADLESS) && {
      executionMode: props.executionMode as ExecutionMode,
    }),
    ...(name?.trim() ? { name: name.trim() } : {}),
    ...(typeof props.color === "string" && { color: props.color }),
    ...((secrets !== undefined || props.secrets === null) && {
      secrets: secrets ?? null,
    }),
    ...(props.enabled !== undefined && {
      enabled: props.enabled as boolean,
    }),
    ...(props.timeoutSec !== undefined &&
      props.timeoutSec !== null && {
        timeoutSec: props.timeoutSec as number,
      }),
    ...(typeof props.shell === "string" && { shell: props.shell }),
    ...(props.onPass !== undefined &&
      props.onPass !== null && {
        onPass: props.onPass as
          | typeof CONDITION_ACTIONS.CONTINUE
          | typeof CONDITION_ACTIONS.STOP_WORKFLOW,
      }),
    ...(props.onFail !== undefined &&
      props.onFail !== null && {
        onFail: props.onFail as
          | typeof CONDITION_ACTIONS.CONTINUE
          | typeof CONDITION_ACTIONS.STOP_WORKFLOW,
      }),
    ...(props.compareSource !== undefined &&
      props.compareSource !== null && {
        compareSource:
          props.compareSource as (typeof COMPARE_SOURCES)[keyof typeof COMPARE_SOURCES],
      }),
    ...(props.operator !== undefined &&
      props.operator !== null && {
        operator: props.operator as ScriptOperator,
      }),
    ...(props.expected !== undefined &&
      props.expected !== null && {
        expected: props.expected as string | number,
      }),
    ...(props.ignoreCase !== undefined &&
      props.ignoreCase !== null && {
        ignoreCase: props.ignoreCase as boolean,
      }),
    ...((props.errorBehavior !== undefined || props.errorBehavior === null) && {
      errorBehavior: cloneErrorBehavior(props.errorBehavior),
    }),
  };
}

/**
 * Build the complete queue step for an EXECUTE_PROMPT submission (dashboard
 * prompt editor). One builder for both the instance-bound append path and the
 * orchestrator's run-addressed append path so an identical payload always
 * produces an identical step.
 */
export function buildEphemeralWorkflowStep(
  text: string,
  properties: unknown,
  promptName?: string
): WorkflowStep {
  return buildWorkflowStepFromProperties(text, properties, promptName);
}

/** Build an authored step from editor properties with exhaustive kind handling. */
export function buildWorkflowStepFromProperties(
  text: string,
  properties: unknown,
  promptName?: string
): WorkflowStep {
  const step = buildUnlinkedWorkflowStepFromProperties(
    text,
    properties,
    promptName
  );
  return withClaimedPresetLink(step, properties);
}

/**
 * The editor says a step it sends is linked to a step preset
 * (`properties.presetLink`, `{ preset, params?, inherited? }`). The claim is
 * only a claim: the marker is recomputed from the built content, and the
 * definition the step lands in decides whether it holds
 * (`adoptLinkedSteps`), so an edited step arrives as an ordinary step.
 */
function withClaimedPresetLink(
  step: WorkflowStep,
  properties: unknown
): WorkflowStep {
  const claim = isRecord(properties) ? properties.presetLink : undefined;
  if (
    !isRecord(claim) ||
    typeof claim.preset !== "string" ||
    typeof claim.unresolved === "string"
  ) {
    return step;
  }
  return relinkClipboardStep(step, {
    preset: claim.preset,
    params: claim.params as PresetLink["params"],
    inherited: claim.inherited as PresetLink["inherited"],
  });
}

function buildUnlinkedWorkflowStepFromProperties(
  text: string,
  properties: unknown,
  promptName?: string
): WorkflowStep {
  const props =
    properties && typeof properties === "object"
      ? (properties as Record<string, unknown>)
      : {};
  const stepType = getStepType(props);
  switch (stepType) {
    case STEP_TYPES.SCRIPT:
      return buildScriptStepFromProperties(text, props, promptName);
    case STEP_TYPES.PROMPT:
      return {
        prompt: text,
        ...(promptName?.trim() ? { name: promptName.trim() } : {}),
        ...buildPromptStepProperties(properties),
      };
    case STEP_TYPES.WORKFLOW:
      // Only a path or an inline definition is a workflow reference. Any other
      // value (`null` included) is an invalid definition, never one to fall
      // back to the text.
      if (props.workflow !== undefined && typeof props.workflow !== "string") {
        const invalid = describeInvalidInlineSubWorkflowDefinition(
          props.workflow
        );
        if (invalid) {
          throw new Error(invalid);
        }
      }
      return {
        type: STEP_TYPES.WORKFLOW,
        // An inline definition has no text form, so keep the object itself.
        // A reference arriving inside it is expanded here, against the
        // definition's own map; a single-step reference root has no map to
        // read until the write boundary stores it, so it stays an unresolved
        // placeholder that is written back as the same reference.
        workflow: isInlineSubWorkflowDefinition(props.workflow)
          ? expandStepPresetReferences(props.workflow, { inlineRoot: true })
          : text,
        ...(promptName?.trim() ? { name: promptName.trim() } : {}),
        ...(typeof props.enabled === "boolean"
          ? { enabled: props.enabled }
          : {}),
        ...(typeof props.color === "string" ? { color: props.color } : {}),
        ...(isScriptStepAction(props.onFail) ? { onFail: props.onFail } : {}),
      };
    default:
      return assertNever(stepType);
  }
}

export function buildPromptStepProperties(
  properties: unknown
): Partial<PromptStep> {
  const props = properties as Record<string, unknown>;
  // For non-nullable properties: null coerces to undefined (removes key from PromptStep).
  // For tri-state nullable properties like agent, skills, secrets, and additionalArgs,
  // null is stored as-is to represent an explicit "none/disabled" override.
  // "Clear to inherit" is handled separately via buildClearUpdates / clearProperties.
  const coerce = <T>(
    v: unknown,
    isValid?: (value: unknown) => boolean
  ): T | undefined =>
    v === null || (isValid !== undefined && !isValid(v)) ? undefined : (v as T);
  const executionMode = coerce<ExecutionMode>(
    props?.executionMode,
    (value) =>
      value === EXECUTION_MODES.INTERACTIVE ||
      value === EXECUTION_MODES.HEADLESS
  );

  return {
    ...(props?.harness !== undefined && {
      harness: coerce<HarnessId>(props.harness),
    }),
    ...(props?.model !== undefined && { model: coerce<string>(props.model) }),
    ...(executionMode !== undefined && { executionMode }),
    ...(props?.agent !== undefined && {
      agent: normalizeAgentSelection(props.agent as string | null),
    }),
    ...(props?.enabled !== undefined && {
      enabled: props.enabled as boolean,
    }),
    ...(typeof props?.color === "string" && { color: props.color }),
    ...(props?.resumeSession !== undefined && {
      resumeSession: coerce<boolean>(props.resumeSession),
    }),
    ...(props?.sessionId !== undefined && {
      sessionId: coerce<string | number>(props.sessionId),
    }),
    ...(props?.mcpServers !== undefined && {
      mcpServers: props.mcpServers as (string | McpServerConfig)[] | null,
    }),
    ...(props?.hooks !== undefined && {
      hooks: props.hooks as UserHookConfig[] | null,
    }),
    ...(props?.endCondition !== undefined && {
      endCondition: coerce<PromptStep["endCondition"]>(props.endCondition),
    }),
    ...(props?.preCondition !== undefined && {
      preCondition: props.preCondition as PromptStep["preCondition"],
    }),
    ...(props?.errorBehavior !== undefined && {
      errorBehavior: props.errorBehavior as ErrorBehavior | null,
    }),
    ...(props?.skills !== undefined && {
      skills: props.skills as string[] | null,
    }),
    ...(props?.secrets !== undefined && {
      secrets: props.secrets as string[] | null,
    }),
    ...(props?.priorContext !== undefined && {
      priorContext: coerce<PriorContext>(props.priorContext),
    }),
    ...((props?.priorContextDetail === PRIOR_CONTEXT_DETAILS.FULL ||
      props?.priorContextDetail === PRIOR_CONTEXT_DETAILS.SUMMARY) && {
      priorContextDetail: props.priorContextDetail,
    }),
    // additionalArgs is three-state: null = explicitly disabled, string = custom, undefined = inherit.
    // Do NOT coerce null to undefined — null must be preserved in PromptStep so the working
    // file retains the "explicitly none" override and the SettingsPropertyResolver stops resolution.
    ...(props?.additionalArgs !== undefined && {
      additionalArgs: props.additionalArgs as string | null,
    }),
    // toolPermissions is three-state: null = explicitly none (inject no flags),
    // object = override, undefined = inherit from workflow.
    // Do NOT coerce null to undefined — null must be preserved so the SettingsPropertyResolver
    // stops resolution and injects no permission flags for this prompt.
    ...(props?.toolPermissions !== undefined && {
      toolPermissions: props.toolPermissions as ToolPermissionsOverride | null,
    }),
    // null (None) is an authored value: it passes no sandbox flags.
    ...(isSandboxRequest(props?.sandbox) && { sandbox: props.sandbox }),
    ...(isSandboxMode(props?.sandboxMode) && {
      sandboxMode: props.sandboxMode,
    }),
    // null (Harness default) is an authored value: it passes no effort.
    ...(isReasoningEffortValue(props?.reasoningEffort) && {
      reasoningEffort: props.reasoningEffort,
    }),
  };
}
