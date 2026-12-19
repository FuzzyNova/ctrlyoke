import { isDeepStrictEqual } from "util";
import type { PromptFile, ExecutionProperties } from "../types/CtrlYokeTypes";
import {
  EXECUTION_MODES,
  PROMPT_PROPERTIES,
  STEP_TYPES,
  type HarnessId,
} from "../types/DashboardConstants";
import {
  assertNever,
  getStepType,
  isPromptStep,
  isScriptStep,
  isScriptStepReference,
  isExecutionStep,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import type { PromptQueue } from "../core/PromptQueue";
import { DefinitionRevisionConflictError } from "../core/orchestration/RevisionPrecondition";
import { retryOnError } from "../utils/RetryUtils";
import { InvalidArgumentError } from "commander";
import type { CliExecutionOptions } from "./CliRunCommandDefinitions";

/** CLI property flag names that can be extended to workflow steps. */
export const ForceableFlag = {
  HARNESS: "harness",
  MODEL: "model",
  HEADLESS: "headless",
  INTERACTIVE: "interactive",
  PERMISSION_MODE: "permission-mode",
  ALLOW_TOOL: "allow-tool",
  DENY_TOOL: "deny-tool",
  RESUME_SESSION: "resume-session",
  SESSION_ID: "session-id",
  SCRIPT_TIMEOUT: "script-timeout",
  SANDBOX: "sandbox",
  SANDBOX_NONE: "sandbox-none",
  SANDBOX_MODE: "sandbox-mode",
  REASONING_EFFORT: "reasoning-effort",
  REASONING_EFFORT_NONE: "reasoning-effort-none",
} as const;

export const FORCE_ALL_KEYWORD = "all";

export type ForceableFlag = (typeof ForceableFlag)[keyof typeof ForceableFlag];

export interface CliPropertyOverrides {
  workflow: Partial<ExecutionProperties>;
  forced: ReadonlySet<ForceableFlag>;
  scriptTimeout?: number;
  /** Effective settings/workflow harness before applying a harness flag. */
  effectiveHarness?: HarnessId;
}

export function buildCliPropertyOverrides(
  options: Pick<
    CliExecutionOptions,
    | "harness"
    | "model"
    | "permissionMode"
    | "allowTool"
    | "denyTool"
    | "headless"
    | "interactive"
    | "resumeSession"
    | "sessionId"
    | "scriptTimeout"
    | "sandbox"
    | "sandboxNone"
    | "sandboxMode"
    | "reasoningEffort"
    | "reasoningEffortNone"
    | "force"
  >,
  defaultHarness?: HarnessId
): CliPropertyOverrides {
  const workflow: Partial<ExecutionProperties> = {};
  if (options.harness) workflow.harness = options.harness as HarnessId;
  if (options.model) workflow.model = options.model;
  if (options.sandboxNone) {
    if (options.sandbox !== undefined) {
      throw new InvalidArgumentError(
        "--sandbox-none cannot be combined with --sandbox or --no-sandbox"
      );
    }
    workflow.sandbox = null;
  } else if (options.sandbox !== undefined) {
    workflow.sandbox = options.sandbox;
  }
  if (options.sandboxMode !== undefined) {
    workflow.sandboxMode = options.sandboxMode;
  }
  if (options.reasoningEffortNone) {
    if (options.reasoningEffort !== undefined)
      throw new InvalidArgumentError(
        "--reasoning-effort-none cannot be combined with --reasoning-effort"
      );
    workflow.reasoningEffort = null;
  } else if (options.reasoningEffort !== undefined)
    workflow.reasoningEffort = options.reasoningEffort;
  if (options.headless) workflow.executionMode = EXECUTION_MODES.HEADLESS;
  else if (options.interactive)
    workflow.executionMode = EXECUTION_MODES.INTERACTIVE;
  if (options.resumeSession !== undefined) {
    workflow.resumeSession = options.resumeSession;
  }
  if (options.sessionId !== undefined) {
    workflow.sessionId = options.sessionId;
    workflow.resumeSession = true;
  }

  if (
    options.permissionMode ||
    options.allowTool?.length ||
    options.denyTool?.length
  ) {
    workflow.toolPermissions = {
      ...(options.permissionMode ? { mode: options.permissionMode } : {}),
      ...(options.allowTool?.length
        ? { allowedTools: [...options.allowTool] }
        : {}),
      ...(options.denyTool?.length
        ? { deniedTools: [...options.denyTool] }
        : {}),
    };
  }

  return {
    workflow,
    forced: parseAndValidateForcedFlags(options),
    ...(options.scriptTimeout !== undefined
      ? { scriptTimeout: options.scriptTimeout }
      : {}),
    ...(defaultHarness ? { effectiveHarness: defaultHarness } : {}),
  };
}

export function applyCliPropertyOverrides(
  workflow: PromptFile,
  overrides: CliPropertyOverrides
): string[] {
  const notices: string[] = [];
  const oldHarness = workflow.harness ?? overrides.effectiveHarness;
  const newHarness = overrides.workflow.harness;
  const modelWasProvided = overrides.workflow.model !== undefined;
  const forceModel = overrides.forced.has(ForceableFlag.MODEL);

  if (
    newHarness &&
    oldHarness &&
    newHarness !== oldHarness &&
    !modelWasProvided &&
    workflow.model
  ) {
    const droppedModel = workflow.model;
    delete workflow.model;
    notices.push(
      `workflow model "${droppedModel}" dropped: it was set for ${oldHarness}`
    );
  }

  if (newHarness) {
    workflow.harness = newHarness;
  }
  if (modelWasProvided) {
    workflow.model = overrides.workflow.model;
  }
  if (overrides.workflow.executionMode !== undefined) {
    workflow.executionMode = overrides.workflow.executionMode;
  }
  if (overrides.workflow.resumeSession !== undefined) {
    workflow.resumeSession = overrides.workflow.resumeSession;
  }
  if (overrides.workflow.sessionId !== undefined) {
    workflow.sessionId = overrides.workflow.sessionId;
  }
  if (overrides.workflow.sandbox !== undefined)
    workflow.sandbox = overrides.workflow.sandbox;
  if (overrides.workflow.sandboxMode !== undefined)
    workflow.sandboxMode = overrides.workflow.sandboxMode;
  if (overrides.workflow.reasoningEffort !== undefined)
    workflow.reasoningEffort = overrides.workflow.reasoningEffort;

  const permissions = overrides.workflow.toolPermissions;
  if (permissions) {
    workflow.toolPermissions = {
      ...(workflow.toolPermissions ?? {}),
      ...permissions,
    };
  }

  if (
    overrides.forced.has(ForceableFlag.SCRIPT_TIMEOUT) &&
    overrides.scriptTimeout !== undefined
  ) {
    for (const preset of Object.values(workflow.conditions ?? {})) {
      preset.timeoutSec = overrides.scriptTimeout;
    }
    if (workflow.preCondition && !("use" in workflow.preCondition)) {
      workflow.preCondition.timeoutSec = overrides.scriptTimeout;
    }
    if (workflow.endCondition && !("use" in workflow.endCondition)) {
      workflow.endCondition.timeoutSec = overrides.scriptTimeout;
    }
  }

  for (const step of getWorkflowSteps(workflow)) {
    for (const flag of overrides.forced) {
      applyForcedFlagToStep(
        step,
        flag,
        workflow,
        overrides,
        oldHarness,
        notices
      );
    }
  }

  if (forceModel) {
    const harnessSteps = new Map<HarnessId | undefined, string[]>();
    for (const step of getWorkflowSteps(workflow)) {
      if (!isPromptStep(step)) continue;
      const harness =
        step.harness ?? workflow.harness ?? overrides.effectiveHarness;
      const labels = harnessSteps.get(harness) ?? [];
      labels.push(getStepLabel(step, workflow));
      harnessSteps.set(harness, labels);
    }
    if (harnessSteps.size > 1) {
      const conflicts = [...harnessSteps.entries()]
        .map(
          ([harness, labels]) =>
            (harness ?? "default harness") + ": " + labels.join(", ")
        )
        .join("; ");
      throw new Error(
        "--force model cannot apply one model across steps using multiple harnesses (" +
          conflicts +
          "); add --force harness"
      );
    }
  }

  return notices;
}

function applyForcedFlagToStep(
  step: WorkflowStep,
  flag: ForceableFlag,
  workflow: PromptFile,
  overrides: CliPropertyOverrides,
  oldHarness: HarnessId | undefined,
  notices: string[]
): void {
  switch (flag) {
    case ForceableFlag.HARNESS:
      if (isPromptStep(step) && overrides.workflow.harness) {
        const priorHarness = step.harness ?? oldHarness;
        step.harness = overrides.workflow.harness;
        if (
          priorHarness !== overrides.workflow.harness &&
          !overrides.forced.has(ForceableFlag.MODEL) &&
          step.model
        ) {
          const droppedModel = step.model;
          delete step.model;
          notices.push(
            getStepLabel(step, workflow) +
              ' model "' +
              droppedModel +
              '" dropped: it was set for ' +
              (priorHarness ?? "the prior harness")
          );
        }
      }
      return;
    case ForceableFlag.MODEL:
      if (isPromptStep(step) && overrides.workflow.model !== undefined) {
        step.model = overrides.workflow.model;
      }
      return;
    case ForceableFlag.HEADLESS:
    case ForceableFlag.INTERACTIVE:
      if (
        isExecutionStep(step) &&
        overrides.workflow.executionMode !== undefined
      ) {
        step.executionMode = overrides.workflow.executionMode;
      }
      return;
    case ForceableFlag.PERMISSION_MODE:
    case ForceableFlag.ALLOW_TOOL:
    case ForceableFlag.DENY_TOOL:
    case ForceableFlag.RESUME_SESSION:
    case ForceableFlag.SESSION_ID:
      if (isPromptStep(step)) {
        applyForcedPromptProperty(step, flag, overrides);
      }
      return;
    case ForceableFlag.SCRIPT_TIMEOUT:
      if (overrides.scriptTimeout !== undefined) {
        const stepType = getStepType(step);
        switch (stepType) {
          case STEP_TYPES.SCRIPT:
            // A preset reference has no timeout of its own to override.
            if (isScriptStep(step) && !isScriptStepReference(step)) {
              step.timeoutSec = overrides.scriptTimeout;
            }
            break;
          case STEP_TYPES.PROMPT:
            if (isPromptStep(step)) {
              if (step.preCondition && !("use" in step.preCondition))
                step.preCondition.timeoutSec = overrides.scriptTimeout;
              if (step.endCondition && !("use" in step.endCondition))
                step.endCondition.timeoutSec = overrides.scriptTimeout;
            }
            break;
          case STEP_TYPES.WORKFLOW:
            break;
          default:
            assertNever(stepType);
        }
      }
      return;
    case ForceableFlag.SANDBOX:
    case ForceableFlag.SANDBOX_NONE:
      if (isPromptStep(step) && overrides.workflow.sandbox !== undefined) {
        step.sandbox = overrides.workflow.sandbox;
      }
      return;
    case ForceableFlag.SANDBOX_MODE:
      if (isPromptStep(step) && overrides.workflow.sandboxMode !== undefined) {
        step.sandboxMode = overrides.workflow.sandboxMode;
      }
      return;
    case ForceableFlag.REASONING_EFFORT:
    case ForceableFlag.REASONING_EFFORT_NONE:
      if (
        isPromptStep(step) &&
        overrides.workflow.reasoningEffort !== undefined
      )
        step.reasoningEffort = overrides.workflow.reasoningEffort;
      return;
  }
}

function parseAndValidateForcedFlags(
  options: Pick<
    CliExecutionOptions,
    | "force"
    | "harness"
    | "model"
    | "headless"
    | "interactive"
    | "permissionMode"
    | "allowTool"
    | "denyTool"
    | "resumeSession"
    | "sessionId"
    | "scriptTimeout"
    | "sandbox"
    | "sandboxNone"
    | "sandboxMode"
    | "reasoningEffort"
    | "reasoningEffortNone"
  >
): Set<ForceableFlag> {
  const requested = (options.force ?? []).flatMap((value) =>
    value.split(",").map((name) => name.trim())
  );
  if (requested.length === 0) return new Set();
  const valid = new Set<string>(Object.values(ForceableFlag));
  const unknown = requested.filter(
    (name) => name !== FORCE_ALL_KEYWORD && !valid.has(name)
  );
  if (unknown.length) {
    throw new Error(
      "--force cannot include " +
        unknown.map((name) => '"' + name + '"').join(", ") +
        "; choose from " +
        [...valid].join(", ") +
        ", " +
        FORCE_ALL_KEYWORD
    );
  }
  const passed = new Map<ForceableFlag, boolean>([
    [ForceableFlag.HARNESS, options.harness !== undefined],
    [ForceableFlag.MODEL, options.model !== undefined],
    [ForceableFlag.HEADLESS, options.headless === true],
    [ForceableFlag.INTERACTIVE, options.interactive === true],
    [ForceableFlag.PERMISSION_MODE, options.permissionMode !== undefined],
    [ForceableFlag.ALLOW_TOOL, (options.allowTool?.length ?? 0) > 0],
    [ForceableFlag.DENY_TOOL, (options.denyTool?.length ?? 0) > 0],
    [ForceableFlag.RESUME_SESSION, options.resumeSession !== undefined],
    [ForceableFlag.SESSION_ID, options.sessionId !== undefined],
    [ForceableFlag.SCRIPT_TIMEOUT, options.scriptTimeout !== undefined],
    [ForceableFlag.SANDBOX, options.sandbox !== undefined],
    [ForceableFlag.SANDBOX_NONE, options.sandboxNone === true],
    [ForceableFlag.SANDBOX_MODE, options.sandboxMode !== undefined],
    [ForceableFlag.REASONING_EFFORT, options.reasoningEffort !== undefined],
    [ForceableFlag.REASONING_EFFORT_NONE, options.reasoningEffortNone === true],
  ]);
  const selected = requested.includes(FORCE_ALL_KEYWORD)
    ? [...passed].filter(([, wasPassed]) => wasPassed).map(([flag]) => flag)
    : (requested as ForceableFlag[]);
  for (const flag of selected) {
    if (!passed.get(flag)) {
      const optionName =
        flag === ForceableFlag.RESUME_SESSION && options.resumeSession === false
          ? "--no-resume-session"
          : "--" + flag;
      throw new Error("--force " + flag + " requires " + optionName);
    }
  }
  return new Set(selected);
}

function getWorkflowSteps(workflow: PromptFile): WorkflowStep[] {
  return [
    ...(workflow.steps ?? []),
    ...(workflow.finalStep ? [workflow.finalStep] : []),
  ];
}

function getStepLabel(step: WorkflowStep, workflow: PromptFile): string {
  if (step === workflow.finalStep) return "finalStep";
  const index = workflow.steps?.indexOf(step) ?? -1;
  return step.name
    ? "step " + (index + 1) + ' ("' + step.name + '")'
    : "step " + (index + 1);
}

function applyForcedPromptProperty(
  step: Extract<WorkflowStep, { prompt: string }>,
  flag: ForceableFlag,
  overrides: CliPropertyOverrides
): void {
  if (
    flag === ForceableFlag.RESUME_SESSION &&
    overrides.workflow.resumeSession !== undefined
  ) {
    step.resumeSession = overrides.workflow.resumeSession;
    if (!overrides.workflow.resumeSession) delete step.sessionId;
  }
  if (
    flag === ForceableFlag.SESSION_ID &&
    typeof overrides.workflow.sessionId === "string"
  ) {
    step.sessionId = overrides.workflow.sessionId;
    step.resumeSession = true;
  }
  const supplied = overrides.workflow.toolPermissions;
  if (!supplied) return;
  const permissions = { ...(step.toolPermissions ?? {}) };
  if (flag === ForceableFlag.PERMISSION_MODE && supplied.mode !== undefined) {
    permissions.mode = supplied.mode;
  }
  if (
    flag === ForceableFlag.ALLOW_TOOL &&
    supplied.allowedTools !== undefined
  ) {
    permissions.allowedTools = [...supplied.allowedTools];
  }
  if (flag === ForceableFlag.DENY_TOOL && supplied.deniedTools !== undefined) {
    permissions.deniedTools = [...supplied.deniedTools];
  }
  if (Object.keys(permissions).length) step.toolPermissions = permissions;
}

/** Times a forced override is re-applied after another writer moved the definition. */
export const FORCED_OVERRIDE_COMMIT_ATTEMPTS = 3;

/**
 * Persist root and `--force` step overrides as one checked definition mutation,
 * so a writer that committed a definition between the CLI's load and this save
 * is detected instead of merged over them (a runtime-only flush adopts the
 * disk definition and drops the overrides without a word).
 *
 * The overrides are applied to the queue's own steps first: after a restore
 * they are copies of the objects `getWorkflowFile()` holds, so overrides
 * applied to that file alone never reach what is saved. On a conflict the
 * queue has resynced from disk, so they are applied again to what the other
 * writer committed and the commit retried; the CLI refuses once the definition
 * keeps moving. Only the successful attempt returns notices.
 */
export async function persistForcedStepOverrides(
  queue: PromptQueue,
  overrides: CliPropertyOverrides
): Promise<string[]> {
  try {
    return await retryOnError(
      async () => {
        // Read the root and queue steps together before applying anything. A
        // conflict resyncs both, so each attempt starts from its loaded definition.
        const workflow = queue.getWorkflowFile();
        const before = new Map(Object.entries(structuredClone(workflow)));
        const definition = { ...workflow, steps: queue.getState().steps };
        const notices = applyCliPropertyOverrides(definition, overrides);
        const after = new Map(Object.entries(definition));
        const properties: Record<string, unknown> = {};
        for (const key of new Set([...before.keys(), ...after.keys()])) {
          if (
            key === PROMPT_PROPERTIES.STEPS ||
            key === PROMPT_PROPERTIES.PARALLEL_GROUPS ||
            key === PROMPT_PROPERTIES.RUNTIME
          )
            continue;
          if (!isDeepStrictEqual(before.get(key), after.get(key)))
            properties[key] = after.get(key);
        }
        await queue.commitInPlaceStepEdits(properties, true);
        return notices;
      },
      {
        maxAttempts: FORCED_OVERRIDE_COMMIT_ATTEMPTS,
        shouldRetry: (error) =>
          error instanceof DefinitionRevisionConflictError,
      }
    );
  } catch (error) {
    if (!(error instanceof DefinitionRevisionConflictError)) throw error;
    throw new Error(
      `Cannot apply --force: the workflow definition kept changing while it was saved (${error.message}); try again`
    );
  }
}
