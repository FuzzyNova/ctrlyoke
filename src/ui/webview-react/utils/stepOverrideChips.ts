import { resolveExecutionProperties } from "@root/types/ExecutionPropertyResolver";
import type { ResolvedProperties } from "@root/types/ExecutionPropertyTypes";
import {
  CONDITION_ACTIONS,
  EXECUTION_MODES,
  MCP_SERVER_IDS,
  MCP_SKILL_NAMES,
  REASONING_EFFORT_UI_LABELS,
  reasoningEffortLabel,
  SESSION_ID_SENTINELS,
  sandboxValueLabel,
} from "@root/types/DashboardConstants";
import { PERMISSION_MODE_OPTIONS_META } from "@root/types/SchemaUiMetadata";
import {
  EXECUTION_PROPERTY_KEYS,
  isMultiStepInlineDefinition,
  isScriptStep,
  isPromptStep,
  isSubWorkflowStep,
  type MultiStepInlineDefinition,
  type PromptStep as CorePromptStep,
  type SubWorkflowStep,
  type WorkflowUsageGuard,
} from "@root/types/CtrlYokeTypes";
import type { PromptStep } from "@root/types/WebviewMessageTypes";
import type { GlobalSettings, WorkflowProperties } from "@store/settingsStore";
import type { WorkflowStep } from "@store/workflowStore";
import type { StepOverrideChip } from "../components/steps/StepDetailRows";
import { priorContextBadge } from "../components/shared/tabBadgeUtils";
import {
  createDefaults,
  toCorePromptStep,
  toCoreWorkflow,
} from "@utils/coreWorkflowAdapter";
import { schemaTitle } from "@utils/schemaPropertyLabels";

/** Visible length of a session ID in chips and banners. */
const SESSION_ID_PREVIEW_LENGTH = 8;

const MCP_SKILL_NAME_SET = new Set<string>(Object.values(MCP_SKILL_NAMES));

/** Shorten a session ID for display; the full ID belongs in a `title`. */
export function formatSessionIdPreview(sessionId: string): string {
  return sessionId.length > SESSION_ID_PREVIEW_LENGTH
    ? `${sessionId.slice(0, SESSION_ID_PREVIEW_LENGTH)}…`
    : sessionId;
}

/**
 * True when `sessionId` names one concrete harness session, not a step
 * number or the final-step sentinel that is re-resolved at run time.
 */
export function isConcreteSessionId(
  sessionId: string | number | undefined
): sessionId is string {
  return (
    typeof sessionId === "string" &&
    sessionId.trim() !== "" &&
    sessionId !== SESSION_ID_SENTINELS.FINAL_STEP &&
    !/^\d+$/.test(sessionId.trim())
  );
}

/** Key-order-independent serialization, with every "none" form collapsed. */
function comparableKey(value: unknown): string {
  let normalized = value;
  if (
    normalized === undefined ||
    normalized === "" ||
    (Array.isArray(normalized) && normalized.length === 0)
  ) {
    normalized = null;
  }
  return JSON.stringify(normalized, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.entries(entry as Record<string, unknown>).sort(([a], [b]) =>
            a.localeCompare(b)
          )
        )
      : entry
  );
}

function basename(path: string): string {
  return path.replace(/.*[\\/]/, "");
}

function shorten(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.substring(0, maxLength)}…` : text;
}

function executionModeChip(
  mode: NonNullable<PromptStep["executionMode"]>
): StepOverrideChip {
  const interactive = mode === EXECUTION_MODES.INTERACTIVE;
  return {
    label: interactive ? "Interactive" : "Headless",
    title: `executionMode: ${mode}`,
    icon: interactive ? "debug-console" : "terminal",
  };
}

function mcpServersChip(
  mcpServers: NonNullable<PromptStep["mcpServers"]> | null
): StepOverrideChip {
  if (mcpServers === null) {
    return { label: "MCP: none", title: "MCP servers explicitly disabled" };
  }
  const count = mcpServers.length;
  if (count === 0) {
    return { label: "MCP: 0", title: "MCP servers explicitly set to empty" };
  }
  const serverIds = mcpServers.map((server) =>
    typeof server === "string" ? server : (server.id ?? "custom")
  );
  const hasCtrlYoke = serverIds.includes(MCP_SERVER_IDS.CTRLYOKE);
  if (hasCtrlYoke && count === 1) {
    return { label: "MCP[ctrlyoke]", title: "MCP: ctrlyoke" };
  }
  return {
    label: hasCtrlYoke ? `MCP[ctrlyoke]+${count - 1}` : `MCP: ${count}`,
    title: serverIds.join(", "),
  };
}

function conditionChip(
  prefix: "ec" | "pc",
  field: "endCondition" | "preCondition",
  condition: PromptStep["endCondition"] | PromptStep["preCondition"]
): StepOverrideChip | undefined {
  if (condition === null) return { label: `${prefix}: disabled` };
  if (condition && "use" in condition) {
    return {
      label: `${prefix}: ${shorten(condition.use, 30)}`,
      title: `${field}: preset ${condition.use}`,
    };
  }
  if (!condition?.script) return undefined;
  return {
    label: `${prefix}: ${shorten(basename(condition.script), 30)}`,
    title: `${field}: ${condition.script}`,
  };
}

interface ChipFieldConfig {
  /** The chip for the step's explicit value, or undefined when it renders none. */
  chip: (step: PromptStep) => StepOverrideChip | undefined;
  /** Adjusts a resolved value before comparing authored against inherited. */
  normalize?: (value: unknown) => unknown;
  /** The `↩ <id>` chip replaces this chip when a concrete session is pinned. */
  replacedBySessionChip?: boolean;
}

/**
 * Step-level fields that render an override chip, in display order. Harness
 * and model are shown in the step's harness/model row instead.
 */
const CHIP_FIELDS = {
  executionMode: {
    chip: (step) => step.executionMode && executionModeChip(step.executionMode),
  },
  agent: {
    chip: (step) =>
      step.agent === null
        ? { label: "agent: none", title: "agent explicitly disabled" }
        : step.agent
          ? {
              label: `agent: ${basename(step.agent)}`,
              title: `agent: ${step.agent}`,
            }
          : undefined,
  },
  skills: {
    chip: (step) =>
      step.skills === null
        ? { label: "skills: none", title: "skills explicitly disabled" }
        : step.skills && step.skills.length > 0
          ? {
              label: `skills: ${step.skills.length}`,
              title: step.skills.join(", "),
            }
          : undefined,
    // Built-in ctrlyoke MCP skills are injected from `mcpServers`, which has
    // its own chip; they never make the skill list itself differ.
    normalize: (value) =>
      Array.isArray(value)
        ? value.filter((skill: string) => !MCP_SKILL_NAME_SET.has(skill))
        : value,
  },
  mcpServers: {
    chip: (step) =>
      step.mcpServers === undefined
        ? undefined
        : mcpServersChip(step.mcpServers),
  },
  hooks: {
    chip: (step) =>
      step.hooks === null
        ? { label: "hooks: none" }
        : step.hooks && step.hooks.length > 0
          ? { label: `hooks: ${step.hooks.length}` }
          : undefined,
  },
  resumeSession: {
    chip: (step) =>
      step.resumeSession === undefined
        ? undefined
        : { label: step.resumeSession ? "resume" : "no resume" },
    replacedBySessionChip: true,
  },
  priorContext: {
    chip: (step) =>
      step.priorContext === undefined
        ? undefined
        : priorContextBadge(step.priorContext),
  },
  endCondition: {
    chip: (step) => conditionChip("ec", "endCondition", step.endCondition),
  },
  preCondition: {
    chip: (step) => conditionChip("pc", "preCondition", step.preCondition),
  },
  additionalArgs: {
    chip: (step) =>
      step.additionalArgs === null
        ? { label: "args: none", title: "additionalArgs explicitly disabled" }
        : step.additionalArgs !== undefined
          ? {
              label: `args: ${shorten(step.additionalArgs, 20)}`,
              title: `additionalArgs: ${step.additionalArgs}`,
            }
          : undefined,
  },
  toolPermissions: {
    chip: (step) => {
      if (step.toolPermissions === null) {
        return {
          label: "perms: none",
          title: schemaTitle("toolPermissions", null),
        };
      }
      if (!step.toolPermissions?.mode) return undefined;
      return {
        label: `perms: ${PERMISSION_MODE_OPTIONS_META[step.toolPermissions.mode]?.short ?? step.toolPermissions.mode}`,
        title: schemaTitle("toolPermissions.mode", step.toolPermissions.mode),
      };
    },
  },
  sandbox: {
    chip: (step) =>
      step.sandbox === undefined
        ? undefined
        : {
            label: `sandbox: ${sandboxValueLabel(step.sandbox).toLowerCase()}`,
            title: schemaTitle("sandbox", step.sandbox),
          },
  },
  sandboxMode: {
    chip: (step) =>
      step.sandboxMode === undefined
        ? undefined
        : {
            label: `sandbox mode: ${step.sandboxMode}`,
            title: schemaTitle("sandboxMode", step.sandboxMode),
          },
  },
  reasoningEffort: {
    chip: (step) =>
      step.reasoningEffort === undefined
        ? undefined
        : {
            label: `effort: ${(step.reasoningEffort === null
              ? REASONING_EFFORT_UI_LABELS.HARNESS_DEFAULT
              : reasoningEffortLabel(step.reasoningEffort)
            ).toLowerCase()}`,
            title: schemaTitle("reasoningEffort", step.reasoningEffort),
          },
  },
} satisfies Partial<
  Record<keyof PromptStep & keyof ResolvedProperties, ChipFieldConfig>
>;

type ChipField = keyof typeof CHIP_FIELDS;

const CHIP_FIELD_NAMES = Object.keys(CHIP_FIELDS) as ChipField[];

/**
 * Fields reset to inherit when computing the inherited baseline. `sessionId`
 * has no chip of its own but must inherit along with `resumeSession`.
 */
const INHERITED_FIELD_NAMES: readonly (keyof CorePromptStep)[] = [
  ...CHIP_FIELD_NAMES,
  "sessionId",
];

/**
 * Build the override chips shown on a step row.
 *
 * A chip appears only when the step's explicit value changes what actually
 * runs: the step is resolved once as authored and once with every chip field
 * inherited, and a field whose two resolved values match gets no chip. That
 * keeps a reply (which pins every property) from rendering a wall of chips
 * that all restate the inherited values. Because the comparison uses the
 * current workflow and global settings, a pinned value's chip reappears as
 * soon as those settings move away from it.
 *
 * A step that resumes one concrete session gets a single `↩ <id>` chip in
 * place of `resume`; its tooltip lists the pinned values whose chips were
 * hidden because they currently match the inherited ones.
 */
export function buildStepOverrideChips(
  step: WorkflowStep,
  workflowProperties: WorkflowProperties,
  globalSettings: GlobalSettings
): StepOverrideChip[] {
  if (isScriptStep(step)) {
    return step.executionMode ? [executionModeChip(step.executionMode)] : [];
  }
  if (isSubWorkflowStep(step)) {
    return buildWorkflowStepChips(step, workflowProperties, globalSettings);
  }
  if (!isPromptStep(step)) {
    return [];
  }

  const workflow = toCoreWorkflow([], null, workflowProperties);
  const context = {
    defaults: createDefaults(globalSettings),
    hostCanProvidePty: true,
  };
  const authoredStep = toCorePromptStep(step);
  const inheritedStep = { ...authoredStep };
  for (const field of INHERITED_FIELD_NAMES) delete inheritedStep[field];
  const authored = resolveExecutionProperties(
    authoredStep,
    workflow,
    context
  ).properties;
  const inherited = resolveExecutionProperties(
    inheritedStep,
    workflow,
    context
  ).properties;

  const sessionId =
    step.resumeSession === true && isConcreteSessionId(step.sessionId)
      ? step.sessionId
      : undefined;

  const chips: StepOverrideChip[] = [];
  const pinned: string[] = [];
  for (const field of CHIP_FIELD_NAMES) {
    const config: ChipFieldConfig = CHIP_FIELDS[field];
    if (sessionId && config.replacedBySessionChip) continue;
    const chip = config.chip(step);
    if (!chip) continue;
    const normalize = config.normalize ?? ((value: unknown) => value);
    if (
      comparableKey(normalize(authored[field])) ===
      comparableKey(normalize(inherited[field]))
    ) {
      pinned.push(chip.label);
    } else {
      chips.push(chip);
    }
  }

  if (sessionId) {
    const titleLines = [`Resumes session ${sessionId}`];
    if (pinned.length > 0) {
      titleLines.push(`Pinned, same as inherited: ${pinned.join(", ")}`);
    }
    chips.unshift({
      label: formatSessionIdPreview(sessionId),
      title: titleLines.join("\n"),
      icon: "reply",
    });
  }
  return chips;
}

function usageGuardChip(guard: WorkflowUsageGuard | null): StepOverrideChip {
  if (guard === null) {
    return { label: "usage guard: off", title: "usageGuard: off" };
  }
  const details = [
    `pause at ${guard.pauseAtPercentUsed}% used`,
    guard.resumeAtReset ? "resume at reset" : undefined,
    guard.fallbackHarnesses?.length
      ? `fall back to ${guard.fallbackHarnesses.join(", ")}`
      : undefined,
  ].filter(Boolean);
  return {
    label: `usage guard: ${guard.pauseAtPercentUsed}%`,
    title: `usageGuard: ${details.join(", ")}`,
  };
}

/**
 * A full inline definition's root execution properties as a prompt step, so
 * they get the same chips (against the same inherited baseline) as an
 * ordinary step in its place: the child inherits the parent's root the way
 * one of the parent's own steps does.
 */
function rootExecutionStep(
  definition: MultiStepInlineDefinition
): WorkflowStep {
  const step: CorePromptStep = { prompt: "" };
  const fields = step as Record<keyof CorePromptStep, unknown>;
  for (const key of EXECUTION_PROPERTY_KEYS) {
    if (definition[key] !== undefined) fields[key] = definition[key];
  }
  return step;
}

/**
 * Chips for a workflow step: `onFail: continue`, an inline definition's own
 * `maxSteps` or `usageGuard` when it differs from what the child would
 * otherwise use, and the execution-property chips of what it runs (a
 * shorthand's own step, or a full definition's root).
 */
function buildWorkflowStepChips(
  step: SubWorkflowStep,
  workflowProperties: WorkflowProperties,
  globalSettings: GlobalSettings
): StepOverrideChip[] {
  const chips: StepOverrideChip[] = [];
  if (step.onFail === CONDITION_ACTIONS.CONTINUE) {
    chips.push({
      label: "on fail: continue",
      title: "onFail: continue (the parent continues when the child fails)",
    });
  }
  const definition = step.workflow;
  // A file child is its own workflow: nothing in it is an override.
  if (typeof definition === "string") return chips;
  // `maxSteps` is inherited from the parent; `usageGuard` is not, so the
  // child would otherwise use the settings default.
  const inheritedMaxSteps =
    workflowProperties.maxSteps ?? globalSettings.maxSteps;
  if (
    definition.maxSteps !== undefined &&
    comparableKey(definition.maxSteps) !== comparableKey(inheritedMaxSteps)
  ) {
    chips.push({
      label: `max steps: ${definition.maxSteps === -1 ? "unlimited" : definition.maxSteps}`,
      title: `maxSteps: ${definition.maxSteps}`,
    });
  }
  if (
    definition.usageGuard !== undefined &&
    comparableKey(definition.usageGuard) !==
      comparableKey(globalSettings.defaultUsageGuard)
  ) {
    chips.push(usageGuardChip(definition.usageGuard));
  }
  const runs = isMultiStepInlineDefinition(definition)
    ? rootExecutionStep(definition)
    : (definition as WorkflowStep);
  return [
    ...chips,
    ...buildStepOverrideChips(runs, workflowProperties, globalSettings),
  ];
}
