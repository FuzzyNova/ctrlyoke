import { describeCheckerProblem } from "./conditions/BuiltInCheckers";
import { effectiveTemplateWorktreePresets } from "../types/BuiltInWorktreePresets";
import { effectiveTemplateConditions } from "../types/BuiltInConditionPresets";
import { expandStepPresetReferences } from "../types/StepPresetLinks";
import {
  isWorktreePresetReference,
  resolveWorktreePreset,
} from "../types/WorktreePresetResolver";
import {
  resolveAuthoredCondition,
  resolveScriptStepReference,
} from "../types/ExecutionPropertyResolver";
import type {
  ConditionPresetReference,
  ScriptStepReference,
  WorktreePresets,
} from "../types/CtrlYokeTypes";
import * as fs from "fs/promises";
import * as path from "path";
import {
  getWorkflowSchemaNode,
  loadCompiledWorkflowSchema,
} from "../utils/WorkflowSchemaValidation";
import {
  INLINE_BOUNDARY_KINDS,
  visitInlineDefinitionBoundaries,
  visitResolvedWorkflowBoundaries,
  type InlineBoundary,
} from "../utils/InlineWorkflowDefinitionWalker";
import type { ErrorObject, ValidateFunction } from "ajv";
import {
  ParallelGroupDefinition,
  PromptFile,
  ParsedPromptFile,
  InlineSubWorkflowDefinition,
  isMultiStepInlineDefinition,
  describeInvalidInlineSubWorkflowDefinition,
  type AuthoredInlineWorkflowDefinition,
  type MultiStepInlineDefinition,
  WorkflowStep,
  SubWorkflowStep,
  isScriptStep,
  isScriptStepReference,
  isPromptStep,
  isParentPriorContext,
  isSubWorkflowStep,
  getStepType,
  assertNever,
  hasExecutableSteps,
  emptyStepField,
  isUnfinishedStep,
  unresolvedPresetReason,
  type ScriptProperties,
  type WorkflowValidationResult,
  type WorkflowValidationWarning,
} from "../types/CtrlYokeTypes";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../utils/ConfigurationUtils";
import { toError } from "../utils/ErrorUtils";
import { isRecord as isObject } from "../utils/JsonTypeGuards";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import { isStableIdRuntime } from "./InlineIdentity";
import { stripLegacyWorkingFileLineageMetadata } from "../utils/WorkingFileMetadata";
import { Log } from "../utils/Log";
import { stripLeadingBom, truncateText } from "../utils/TextUtils";
import {
  getPromptMarkdownText,
  splitMarkdownFrontmatter,
} from "../utils/MarkdownFrontmatter";
import { getVariableKeyErrors } from "../utils/KeyValueKeyKinds";
import { stepParentOutputReads } from "../utils/ParentOutputReads";
import type { PlatformAdapter } from "../platform/PlatformAdapter";
import {
  emitUserFeedback,
  notifyUserFeedback,
  type UserFeedbackSink,
} from "./UserFeedbackSink";
import {
  STEP_TYPES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES,
  INLINE_WORKFLOW_TEMPLATE_HARNESS_ERROR,
  PROMPT_PROPERTIES,
  WORKFLOW_VALIDATION_WARNING_CODES,
  type WorkflowDocumentIssueSeverity,
  USER_FEEDBACK_ACTIONS,
  USER_FEEDBACK_SEVERITY,
  PROMPT_FILE_RESOLUTION_STATUSES,
} from "../types/DashboardConstants";
import {
  CTRLYOKE_FILE_KINDS,
  type WorkflowFileKind,
} from "../types/DashboardConstants";
import {
  describeIncompleteComparison,
  isComparisonIncomplete,
} from "../utils/ScriptComparison";
import { exceedsLimit } from "../utils/LimitUtils";
import {
  getEffectiveMaxStepsSource,
  resolveEffectiveMaxSteps,
} from "../utils/QueueLimitUtils";
import { buildQueueSizeLimitStopReason } from "../utils/GuardrailStopMessages";
import {
  locateWorkflowPath,
  workflowPathFromInstancePath,
} from "../utils/WorkflowDefinitionPath";
import { PromptFileResolver } from "./PromptFileResolver";
import {
  getParallelSiblingReferenceIssues,
  normalizeParallelGroupTopology,
  ParallelSiblingReferenceError,
  type ParallelSiblingReferenceIssue,
  type ResolvedParallelItem,
} from "./ParallelGroupTopology";
import {
  hasEmptyParallelGroups,
  normalizeInlineWorkflowDefinition,
} from "./InlineWorkflowNormalizer";
import {
  getInlineReferenceBoundIssues,
  inlineFinalParentPosition,
  inlineParentPositionAt,
  type InlineParentPosition,
} from "./InlineWorkflowReferenceBounds";
import {
  buildMultiStepPromptFile,
  buildPromptStepFromSource,
  buildScriptStepFromSource,
  buildSubWorkflowStepFromSource,
  copyWorkflowLevelProperties,
  isParallelItemSource,
  normalizeQueueItems,
  readParallelItem,
  type ParallelValidationProperties,
} from "./WorkflowRootNormalization";
import {
  CURRENT_SCHEMA_VERSIONS,
  assertWritableSchema,
  isNewerSchemaError,
  PERSISTED_STORES,
  type NewerSchemaError,
} from "../utils/PersistedSchemaGuard";
import { migrateWorkflowAndRunToCurrent } from "../utils/FormatMigrations";
import { loadYamlDocument, WORKFLOW_YAML_SCHEMA } from "./WorkflowYamlSchema";
import { getErrorMessage } from "../utils/ErrorUtils";

export interface WorkflowTextValidationIssue {
  instancePath: string;
  message: string;
  severity: WorkflowDocumentIssueSeverity;
  position?: { readonly line: number; readonly column: number };
}

export interface WorkflowTextValidationResult {
  readonly issues: WorkflowTextValidationIssue[];
}

class WorkflowStructureValidationError extends Error {
  constructor(
    message: string,
    readonly instancePath: string
  ) {
    super(message);
  }
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** Where the schema lists the root keys an inline definition rejects. */
const INLINE_FORBIDDEN_KEYS_SCHEMA_POINTER =
  "/$defs/inlineWorkflowDefinition/not/anyOf";
let forbiddenInlineRootKeys: readonly string[] | undefined;

/**
 * Root keys an inline definition rejects (file metadata, trust roots and the
 * run bookkeeping of a working file), read from the schema's
 * `inlineWorkflowDefinition` so the parser keeps no second list.
 */
function getForbiddenInlineRootKeys(): readonly string[] {
  if (forbiddenInlineRootKeys) return forbiddenInlineRootKeys;
  const arms = getWorkflowSchemaNode(INLINE_FORBIDDEN_KEYS_SCHEMA_POINTER);
  const keys = (Array.isArray(arms) ? arms : []).flatMap((arm) =>
    isObject(arm) && Array.isArray(arm.required)
      ? arm.required.filter((key): key is string => typeof key === "string")
      : []
  );
  // Without the list every forbidden key would silently be accepted.
  if (keys.length === 0) {
    throw new Error(
      `The workflow schema lists no forbidden inline keys at ${INLINE_FORBIDDEN_KEYS_SCHEMA_POINTER}`
    );
  }
  forbiddenInlineRootKeys = keys;
  return keys;
}

export interface InlineForbiddenKeyIssue {
  readonly pointer: string;
  readonly message: string;
}

/**
 * Forbidden keys inside a step's inline definition, at any depth: the trust,
 * file and run-bookkeeping keys at each definition root, and `_runtime` at
 * every definition and step boundary, including `finalStep`, parallel members
 * and nested inline workflows. Only workflow structure is searched, so a
 * variable named `_runtime` or `schemaVersion` is fine. `_runtime` on the
 * wrapper step itself is the run's own linkage and is allowed.
 *
 * @param stepPointer JSON pointer of the wrapper step; each issue points at
 *   the offending key beneath it.
 * @param runFile The step comes from a draft or run file, which stores the
 *   stable ids of an inline body (`_runtime.stepId` on a step or member,
 *   `_runtime.groupId` on a `parallel` item) and nothing else in `_runtime`.
 *   Authored input never sets it, so an authored file cannot carry an id.
 */
export function inlineForbiddenKeyIssues(
  step: SubWorkflowStep,
  stepPointer = "",
  outerTemplate = false,
  runFile = false
): InlineForbiddenKeyIssue[] {
  const issues: InlineForbiddenKeyIssue[] = [];
  const rootKeys = getForbiddenInlineRootKeys();
  // A file's own root keeps its trust roots, which an inline body may not.
  const snapshotRootKeys = rootKeys.filter(
    (key) => key !== PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS
  );
  const checkSnapshotField = (node: object, pointer: string): void => {
    if (!isObject(node) || !hasOwn(node, PROMPT_PROPERTIES.RESOLVED_WORKFLOW))
      return;
    const message = !runFile
      ? INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.RESOLVED_WORKFLOW
      : typeof node[PROMPT_PROPERTIES.WORKFLOW_REF] !== "string"
        ? INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.RESOLVED_WORKFLOW_ON_INLINE
        : undefined;
    if (message) {
      issues.push({
        pointer: `${pointer}/${PROMPT_PROPERTIES.RESOLVED_WORKFLOW}`,
        message,
      });
    }
  };
  const inspect = ({ node, kind, pointer }: InlineBoundary): void => {
    // A snapshot root is a file's definition, not a wrapper step.
    if (kind !== INLINE_BOUNDARY_KINDS.SNAPSHOT) {
      checkSnapshotField(node, pointer);
    }
    const harness = node[PROMPT_PROPERTIES.HARNESS];
    const pattern = getWorkflowSchemaNode("/$defs/templatePlaceholder/pattern");
    if (
      !outerTemplate &&
      typeof harness === "string" &&
      typeof pattern === "string" &&
      new RegExp(pattern).test(harness)
    ) {
      issues.push({
        pointer: `${pointer}/harness`,
        message: INLINE_WORKFLOW_TEMPLATE_HARNESS_ERROR,
      });
    }
    const keys =
      kind === INLINE_BOUNDARY_KINDS.DEFINITION
        ? rootKeys
        : kind === INLINE_BOUNDARY_KINDS.SNAPSHOT
          ? snapshotRootKeys
          : [PROMPT_PROPERTIES.RUNTIME];
    for (const key of keys) {
      if (!hasOwn(node, key)) continue;
      if (
        kind === INLINE_BOUNDARY_KINDS.SNAPSHOT &&
        key === PROMPT_PROPERTIES.PARALLEL_GROUPS &&
        hasEmptyParallelGroups(node)
      )
        continue;
      if (
        runFile &&
        kind === INLINE_BOUNDARY_KINDS.STEP &&
        key === PROMPT_PROPERTIES.RUNTIME &&
        isStableIdRuntime(
          node,
          pointer.endsWith(`/${PROMPT_PROPERTIES.FINAL_STEP}`)
        )
      )
        continue;
      const prefix =
        key === PROMPT_PROPERTIES.RUNTIME
          ? INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.RUNTIME
          : INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.FILE_LEVEL;
      issues.push({
        pointer: `${pointer}/${key}`,
        message: `${prefix}: '${key}'`,
      });
    }
  };
  // The wrapper's own field: refused in authored input before anything else,
  // including a top-level file step, whose `workflow` is a string.
  checkSnapshotField(step, stepPointer);
  if (typeof step.workflow === "string") {
    if (runFile) visitResolvedWorkflowBoundaries(step, stepPointer, inspect);
    return issues;
  }
  visitInlineDefinitionBoundaries(
    step.workflow,
    `${stepPointer}/${PROMPT_PROPERTIES.WORKFLOW_REF}`,
    inspect,
    { snapshots: runFile }
  );
  return issues;
}

/** `inlineForbiddenKeyIssues` as labelled messages, for callers without pointers. */
export function inlineForbiddenKeyErrors(
  step: SubWorkflowStep,
  label: string,
  outerTemplate = false
): string[] {
  return inlineForbiddenKeyIssues(step, "", outerTemplate).map(
    ({ pointer, message }) => `${label}: ${message} (at ${pointer})`
  );
}

/** One finding about an inline definition, with the JSON pointer it belongs to. */
export interface InlineWorkflowIssue {
  readonly pointer: string;
  readonly message: string;
  /**
   * True for a malformed definition or a forbidden key. Editors report those
   * ahead of the schema's own noise, which they usually cause.
   */
  readonly shape: boolean;
}

export interface InlineWorkflowValidationOptions {
  /** JSON pointer of the wrapper step, for pointers in a parsed document. */
  readonly stepPointer?: string;
  /** The outermost file has `_templateMeta`, so an inline harness placeholder may stay. */
  readonly outerTemplate?: boolean;
  /** Where the wrapper step sits in its parent, when known: bounds `$parent:step:N`. */
  readonly parentPosition?: InlineParentPosition;
  /**
   * A definition with no steps is unfinished, not an error (see
   * `WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_INLINE_WORKFLOW`). Any load sets
   * it, authored files included; only a launch parse
   * (`refuseEmptyInlineWorkflows`) leaves it off.
   */
  readonly allowEmptyDefinitions?: boolean;
  /** The step is in a draft or run file, where an inline body may hold its stable ids. */
  readonly runFile?: boolean;
}

/** Controls whether a file may carry an empty inline workflow. */
export interface PromptFileParseOptions {
  /**
   * Used when parsing a file to launch it instead of viewing it: an inline
   * workflow with no steps is refused. An empty prompt or script step still
   * loads (with its warning); the startup pipeline refuses it by name.
   */
  refuseEmptyInlineWorkflows?: boolean;
}

/** A finding in the frame of the definition it was raised in. */
interface InlineDefinitionIssue extends InlineWorkflowIssue {
  /** True when the message already names a step of that definition. */
  readonly stepScoped: boolean;
}

/**
 * Carry a finding from an inline definition up to the step that holds it:
 * `Step 3: <about the definition>` or `Step 3 → inline Step 2: <about a step>`.
 */
function scopeInlineIssue(
  locator: string,
  issue: InlineDefinitionIssue
): InlineDefinitionIssue {
  return {
    ...issue,
    message: issue.stepScoped
      ? `${locator} → inline ${issue.message}`
      : `${locator}: ${issue.message}`,
    stepScoped: true,
  };
}

const EMPTY_FINAL_STEP_MESSAGES = {
  [STEP_TYPES.PROMPT]: "Final step: Empty prompt text",
  [STEP_TYPES.SCRIPT]: "Final step: Empty script command",
} as const;

/** One finding of `collectStepValidation`; `stepIndex` is the 0-based flat step it belongs to. */
interface StepValidationIssue {
  readonly message: string;
  readonly stepIndex?: number;
}

interface StepValidationOptions {
  finalStep?: WorkflowStep | null;
  parallelGroups?: ParallelGroupDefinition[];
  workflowProperties?: ParallelValidationProperties;
  globalMaxSteps?: number;
  outerTemplate?: boolean;
  /** False when the caller validates nested inline definitions itself. Default true. */
  inlineDefinitions?: boolean;
  /** `ctrlyoke validate`: warn on `$parent:` reads in the file's own steps. */
  warnOnParentReferences?: boolean;
  /**
   * An inline workflow with no steps loads with a diagnostic instead of
   * failing, and an empty step is allowed unless `allowEmptySteps` says
   * otherwise. The file's own emptiness check is unaffected.
   */
  workingFile?: boolean;
  /** Set only for a nested inline definition validated in a working file. */
  allowEmptyInline?: boolean;
  /**
   * An enabled step with no prompt or script text is not an error: the load
   * reports it as an `EMPTY_STEP` warning instead (see `emptyStepWarnings`).
   * Defaults to `workingFile`; a nested inline definition sets it itself.
   */
  allowEmptySteps?: boolean;
  /**
   * The steps are read from run storage, so an inline body may hold its stable
   * ids. Independent of `workingFile`, which says only whether unfinished work may load.
   */
  runFile?: boolean;
}

/** Where each flat step of an authored inline definition sits in its document. */
interface InlineStepSite {
  readonly node: unknown;
  readonly pointer: string;
  /** Where the step sits in its own definition, which is the parent of anything it launches. */
  readonly position: InlineParentPosition;
}

interface InlineStepSites {
  readonly steps: readonly InlineStepSite[];
  readonly finalStep: InlineStepSite;
}

/**
 * The authored node and pointer of each step the normalizer produces, in the
 * same order: queue steps with `parallel:` members expanded, then `finalStep`.
 * A single-step definition is its own step.
 */
function inlineStepSites(
  definition: AuthoredInlineWorkflowDefinition,
  pointer: string
): InlineStepSites {
  const finalStep = {
    node: undefined as unknown,
    pointer: `${pointer}/${PROMPT_PROPERTIES.FINAL_STEP}`,
    position: inlineFinalParentPosition(0),
  };
  if (!isMultiStepInlineDefinition(definition)) {
    return {
      steps: [
        { node: definition, pointer, position: inlineParentPositionAt(0) },
      ],
      finalStep,
    };
  }
  const steps: Array<{ node: unknown; pointer: string }> = [];
  const groups: Array<{ startIndex: number; endIndex: number }> = [];
  (Array.isArray(definition.steps) ? definition.steps : []).forEach(
    (item, index) => {
      const itemPointer = `${pointer}/${PROMPT_PROPERTIES.STEPS}/${index}`;
      if (!isParallelItemSource(item)) {
        steps.push({ node: item, pointer: itemPointer });
        return;
      }
      const members = Array.isArray(item.parallel) ? item.parallel : [];
      if (members.length > 0) {
        groups.push({
          startIndex: steps.length,
          endIndex: steps.length + members.length - 1,
        });
      }
      members.forEach((member, memberIndex) =>
        steps.push({
          node: member,
          pointer: `${itemPointer}/${PROMPT_PROPERTIES.PARALLEL}/${memberIndex}`,
        })
      );
    }
  );
  finalStep.node = definition.finalStep;
  finalStep.position = inlineFinalParentPosition(steps.length);
  return {
    steps: steps.map((step, index) => ({
      node: step.node,
      pointer: step.pointer,
      position: inlineParentPositionAt(index, groups),
    })),
    finalStep,
  };
}

/**
 * Validate the inline definition of a workflow step, as a workflow in its own
 * right: step numbers are local to it, so a reference may only name steps
 * before it, and its first step has none. Recurses into nested definitions
 * (queue, parallel members, `finalStep` and a shorthand `type: workflow`
 * root) and includes `inlineForbiddenKeyIssues`, so a caller makes one call.
 *
 * Messages are labelled with `label` (`Step 3`, `Final step`) and, for a
 * nested finding, the path down to it (`Step 3 → inline Step 2: ...`). A file
 * path has no inline definition, but its recorded snapshot is validated in run-file mode.
 */
export function inlineWorkflowIssues(
  step: SubWorkflowStep,
  label: string,
  options: InlineWorkflowValidationOptions = {}
): InlineWorkflowIssue[] {
  inlineValidationParser ??= new PromptFileParser();
  return inlineValidationParser.validateInlineWorkflow(step, label, options);
}

/**
 * Whether a workflow root is a template (it carries `_templateMeta`): its
 * `{placeholder}` values are filled in when it is instantiated, so inline
 * definitions inside it are validated as a template's (`outerTemplate`).
 */
export function isTemplateWorkflow(root: object): boolean {
  return Object.prototype.hasOwnProperty.call(
    root,
    PROMPT_PROPERTIES.TEMPLATE_META
  );
}

/** `inlineWorkflowIssues` as messages that carry their pointer, for callers without one. */
export function inlineWorkflowErrors(
  step: SubWorkflowStep,
  label: string,
  outerTemplate = false
): string[] {
  return formatInlineIssuesAsErrors(
    inlineWorkflowIssues(step, label, { outerTemplate })
  );
}

/** The step's own definition pointer needs no suffix; a deeper finding names its place. */
function formatInlineIssuesAsErrors(
  issues: readonly InlineWorkflowIssue[]
): string[] {
  const definitionPointer = `/${PROMPT_PROPERTIES.WORKFLOW_REF}`;
  return issues.map(({ pointer, message }) =>
    pointer === definitionPointer ? message : `${message} (at ${pointer})`
  );
}

/** Stateless; created on first use so free functions need no parser from a caller. */
let inlineValidationParser: PromptFileParser | undefined;

/** A step's `name` is capped at this length by the workflow schema. */
const DISPLAY_NAME_MAX_LENGTH = 100;

/**
 * A display name from a `.prompt.md` frontmatter value (`description` for the
 * step, `name` for the workflow): one line, cut to the schema's limit.
 * Anything that isn't a non-empty string gives no name, so the dashboard
 * falls back to the prompt preview or the file name.
 */
function frontmatterDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine
    ? truncateText(oneLine, DISPLAY_NAME_MAX_LENGTH - 1)
    : undefined;
}

/**
 * Resolve the authored workflow path used for stable identity. Working files
 * retain the source path in `originalFile`; parsed files use their own path.
 */
export function getAuthoredSourcePath(
  parsedFilePath: string,
  originalFile?: string
): string {
  return originalFile ?? parsedFilePath;
}

export class PromptFileParser {
  lastNewerSchemaError?: NewerSchemaError;
  lastParseError?: Error;
  private promptSchema: any;
  private strictValidator?: ValidateFunction;
  private relaxedValidator?: ValidateFunction;

  private async readWorkflowFileContent(filePath: string): Promise<string> {
    const content = await fs.readFile(filePath, "utf8");
    return stripLeadingBom(content);
  }

  constructor(
    private readonly platform?: PlatformAdapter,
    private readonly userFeedbackSink?: UserFeedbackSink
  ) {
    this.loadSchemas();
  }

  private loadSchemas(): void {
    try {
      const compiled = loadCompiledWorkflowSchema();
      this.promptSchema = compiled.schema;
      this.strictValidator = compiled.strictValidator;
      this.relaxedValidator = compiled.relaxedValidator;
    } catch (error) {
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        "ctrlyoke: Failed to load validation schema",
        undefined,
        error
      );
    }
  }

  /**
   * Parse and validate a prompt file
   * Supports .ctrlyoke.yaml/.yml, .ctrlyoke.json, and .prompt.md files
   */
  async parsePromptFile(
    filePath: string,
    options: PromptFileParseOptions = {}
  ): Promise<ParsedPromptFile | null> {
    return this.parsePromptFileFrom(
      filePath,
      () => this.readWorkflowFileContent(filePath),
      options
    );
  }

  /**
   * {@link parsePromptFile} for content the caller already read: `bytes` are
   * what `filePath` held, so a caller that hashes them records the hash of
   * exactly what was parsed. `filePath` names the format and is the base for
   * relative references; it is not read.
   */
  async parsePromptFileContent(
    filePath: string,
    bytes: Buffer,
    options: PromptFileParseOptions = {}
  ): Promise<ParsedPromptFile | null> {
    return this.parsePromptFileFrom(
      filePath,
      async () => stripLeadingBom(bytes.toString("utf8")),
      options
    );
  }

  private async parsePromptFileFrom(
    filePath: string,
    readContent: () => Promise<string>,
    options: PromptFileParseOptions
  ): Promise<ParsedPromptFile | null> {
    this.lastNewerSchemaError = undefined;
    this.lastParseError = undefined;
    try {
      const ext = path.extname(filePath).toLowerCase();

      // Handle markdown prompt files differently
      if (ext === ".md") {
        return this.parseMarkdownPromptFrom(filePath, readContent);
      }

      const content = await readContent();
      let parsed: any;

      // Parse based on file extension
      if (ext === ".yaml" || ext === ".yml") {
        // Parse YAML
        try {
          parsed = loadYamlDocument(content, {
            filename: filePath,
            schema: WORKFLOW_YAML_SCHEMA,
            json: false, // Use YAML semantics, not JSON compatibility mode
          });
        } catch (yamlError: any) {
          throw new Error(
            `YAML parsing error: ${yamlError.message || yamlError}`
          );
        }
      } else if (ext === ".json") {
        // Parse JSON (.ctrlyoke.json only, .prompt.json removed)
        parsed = JSON.parse(content);
      } else {
        throw new Error(
          `Unsupported file extension: ${ext}. Supported: .yaml, .yml, .json, .md`
        );
      }

      if (
        WorkflowPaths.parseWorkingFileAddressFromPath(filePath) &&
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        stripLegacyWorkingFileLineageMetadata(parsed);
      }

      const { workflow, warnings } =
        await this.validateAndNormalizeWithWarnings(
          parsed,
          filePath,
          !options.refuseEmptyInlineWorkflows
        );
      return PromptFileParser.withWarnings(
        workflow,
        warnings,
        isObject(parsed) && hasOwn(parsed, "_templateMeta")
      );
    } catch (error) {
      if (isNewerSchemaError(error)) {
        this.lastNewerSchemaError = error;
        emitUserFeedback(this.userFeedbackSink, {
          severity: USER_FEEDBACK_SEVERITY.ERROR,
          message: error.message,
          action: USER_FEEDBACK_ACTIONS.UPDATE_EXTENSION,
        });
        return null;
      }
      this.lastParseError = toError(error);
      Log.debug(`[PromptFileParser] Failed to parse file ${filePath}`);
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `ctrlyoke: Failed to parse ${path.basename(filePath)}: ${error}`,
        undefined,
        error
      );
      return null;
    }
  }

  /**
   * Validate an already-parsed object against the schema and normalize it into
   * a parsed workflow with warnings. Shared by parsePromptFile (disk-backed) and callers that
   * already have a parsed object in memory (e.g. template variable substitution)
   * and only need the same schema/normalization guarantees applied.
   * @param parsed Raw parsed YAML/JSON object (no `_templateMeta` or other authoring-only keys)
   * @param contentPath Path used to resolve relative `@file` prompt references; does not need to exist on disk
   */
  async validateAndNormalize(
    parsed: any,
    contentPath: string
  ): Promise<ParsedPromptFile> {
    const { workflow, warnings } = await this.validateAndNormalizeWithWarnings(
      parsed,
      contentPath
    );
    return PromptFileParser.withWarnings(
      workflow,
      warnings,
      isObject(parsed) && hasOwn(parsed, "_templateMeta")
    );
  }

  /** Return non-blocking schema warnings without running workflow normalization. */
  getSchemaWarnings(parsed: unknown): WorkflowValidationWarning[] {
    return this.validateSchemaAndGetWarnings(parsed);
  }

  /**
   * Validate unsaved workflow text without normalizing, loading, logging or
   * notifying. Kept host-agnostic for dashboard and language-server callers.
   */
  validateWorkflowText(
    text: string,
    kind: WorkflowFileKind,
    globalMaxSteps?: number
  ): WorkflowTextValidationResult {
    let sourceLineOffset = 0;
    try {
      let parsed: unknown;
      if (kind === CTRLYOKE_FILE_KINDS.PROMPT_MARKDOWN) {
        const located = splitMarkdownFrontmatter(text);
        if (!located) return { issues: [] };
        sourceLineOffset =
          text.slice(0, text.indexOf(located.frontmatter)).split("\n").length -
          1;
        const frontmatter = loadYamlDocument(located.frontmatter, {
          schema: WORKFLOW_YAML_SCHEMA,
        });
        if (
          frontmatter !== null &&
          frontmatter !== undefined &&
          !isObject(frontmatter)
        ) {
          return {
            issues: [
              {
                instancePath: "",
                message:
                  "Markdown frontmatter must contain a YAML mapping or null",
                severity: "error",
              },
            ],
          };
        }
        this.validateWorkflowBeforeNormalization(
          frontmatter,
          "prompt.prompt.md",
          "Markdown frontmatter",
          true
        );
        return { issues: [] };
      } else if (kind === CTRLYOKE_FILE_KINDS.WORKFLOW_JSON) {
        parsed = JSON.parse(text);
      } else {
        parsed = loadYamlDocument(text, { schema: WORKFLOW_YAML_SCHEMA });
      }

      const validation = this.validateWorkflowBeforeNormalization(
        structuredClone(parsed),
        kind === CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
          ? "workflow.ctrlyoke.json"
          : "workflow.ctrlyoke.yaml",
        kind === CTRLYOKE_FILE_KINDS.WORKFLOW_JSON ? "JSON" : "YAML"
      );
      const issues = [...validation.issues];
      if (
        validation.issues.every(
          (issue) =>
            issue.severity !== COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
        ) &&
        isObject(validation.parsed) &&
        Array.isArray(validation.parsed.steps)
      ) {
        const stepCount = (validation.parsed.steps as unknown[]).reduce<number>(
          (count, entry) =>
            count +
            (isObject(entry) && Array.isArray(entry.parallel)
              ? entry.parallel.length
              : 1),
          0
        );
        const workflowMaxSteps =
          typeof validation.parsed.maxSteps === "number"
            ? validation.parsed.maxSteps
            : undefined;
        const warning = this.getStepLimitWarning(
          stepCount,
          workflowMaxSteps,
          globalMaxSteps
        );
        if (warning) {
          issues.push({
            instancePath: warning.propertyPointer,
            message: warning.message,
            severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
          });
        }
      }
      return { issues };
    } catch (error) {
      const issue: WorkflowTextValidationIssue = {
        instancePath:
          error instanceof WorkflowStructureValidationError
            ? error.instancePath
            : "",
        message: getErrorMessage(error),
        severity: "error",
      };
      const mark = (error as { mark?: { line?: number; column?: number } })
        ?.mark;
      if (
        mark &&
        typeof mark.line === "number" &&
        typeof mark.column === "number"
      ) {
        issue.position = {
          line: mark.line + sourceLineOffset + 1,
          column: mark.column + 1,
        };
      } else if (error instanceof SyntaxError) {
        const match = /position\s+(\d+)/i.exec(error.message);
        if (match) {
          const before = text.slice(0, Number(match[1]));
          issue.position = {
            line: (before.match(/\n/g)?.length ?? 0) + 1,
            column: before.length - before.lastIndexOf("\n"),
          };
        }
      }
      return { issues: [issue] };
    }
  }

  private async validateAndNormalizeWithWarnings(
    parsed: any,
    contentPath: string,
    allowEmptyInlineWorkflows = true
  ): Promise<{ workflow: PromptFile; warnings: WorkflowValidationWarning[] }> {
    // An inline workflow with no steps yet is unfinished, not a load failure,
    // in any file (a launch parse turns that off). Whether the file sits in run
    // storage (`runFile`) only decides whether bodies may hold stable ids.
    const validation = this.validateWorkflowBeforeNormalization(
      parsed,
      contentPath,
      path.extname(contentPath).toLowerCase() === ".json" ? "JSON" : "YAML",
      false,
      allowEmptyInlineWorkflows,
      WorkflowPaths.parseWorkingFileAddressFromPath(contentPath) !== undefined
    );
    const errors = validation.issues.filter(
      (issue) => issue.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    );
    if (errors.length > 0) {
      throw new Error(
        `Validation failed: ${errors.map((issue) => `${issue.instancePath}: ${issue.message}`).join(", ")}`
      );
    }
    parsed = validation.parsed;
    const warnings = validation.warnings;
    const workflow = await this.normalizePromptFile(parsed, contentPath);
    workflow.schemaVersion =
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.WORKFLOW_DEFINITION];
    return { workflow, warnings };
  }

  /**
   * Shared, side-effect-free checks run before workflow normalization. The
   * file loader consumes the migrated value and warnings; editor callers get
   * the same findings without logging, notifications or filesystem access.
   */
  private validateWorkflowBeforeNormalization(
    source: unknown,
    contentPath: string,
    format: string,
    markdownFrontmatter = false,
    allowEmptyInline = true,
    runFile = false
  ): {
    parsed: unknown;
    issues: WorkflowTextValidationIssue[];
    warnings: WorkflowValidationWarning[];
  } {
    this.assertSupportedWorkflowSchema(source, contentPath, format);
    let parsed = markdownFrontmatter
      ? source
      : migrateWorkflowAndRunToCurrent(source);
    if (markdownFrontmatter) return { parsed, issues: [], warnings: [] };

    // The read boundary for linked steps: the schema checks the authored
    // `{ preset, … }` references, and everything after it (and every reader
    // of the result) sees them expanded.
    const authored = parsed;
    parsed = expandStepPresetReferences(parsed);

    const issues: WorkflowTextValidationIssue[] = [];
    try {
      this.validateAuthoredParallelStructure(parsed);
    } catch (error) {
      issues.push({
        instancePath:
          error instanceof WorkflowStructureValidationError
            ? error.instancePath
            : "",
        message: getErrorMessage(error),
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
      });
    }
    if (isObject(parsed) && isObject(parsed.vars)) {
      const variableKeyErrors = getVariableKeyErrors(Object.keys(parsed.vars));
      if (variableKeyErrors.length > 0) {
        issues.push({
          instancePath: "/vars",
          message: variableKeyErrors.join(", "),
          severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
        });
      }
    }
    if (isObject(parsed) && isObject(parsed.conditions)) {
      for (const [presetName, preset] of Object.entries(parsed.conditions)) {
        if (!isObject(preset) || !Array.isArray(preset.params)) continue;
        const envKeys = new Set(
          (isObject(preset.env) ? Object.keys(preset.env) : []).map((key) =>
            key.toLowerCase()
          )
        );
        const paramNames = new Set<string>();
        for (const param of preset.params) {
          if (typeof param !== "string") continue;
          const normalizedParam = param.toLowerCase();
          if (paramNames.has(normalizedParam)) {
            issues.push({
              instancePath: `/conditions/${PromptFileParser.escapePointerSegment(presetName)}/params`,
              message: `Parameter "${param}" duplicates another parameter name`,
              severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
            });
          }
          paramNames.add(normalizedParam);
          if (envKeys.has(normalizedParam)) {
            issues.push({
              instancePath: `/conditions/${PromptFileParser.escapePointerSegment(presetName)}/params`,
              message: `Parameter "${param}" collides with a key in the preset's env`,
              severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
            });
          }
        }
      }
    }

    const validation = this.validateSchema(authored);
    const warningByPointer = new Map(
      validation.warnings.map((warning) => [warning.propertyPointer, warning])
    );
    for (const error of validation.errors) {
      const property = error.params.unevaluatedProperty;
      const instancePath =
        typeof property === "string"
          ? PromptFileParser.joinPointer(error.instancePath, property)
          : error.instancePath;
      const warning = warningByPointer.get(instancePath);
      issues.push({
        instancePath,
        message:
          warning?.message ??
          (typeof property === "string"
            ? `Unknown property '${property}' at ${instancePath}: ${error.message ?? "schema validation failed"}`
            : (error.message ?? "Schema validation failed")),
        severity: warning
          ? COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
          : COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
      });
    }
    for (const warning of validation.warnings) {
      issues.push({
        instancePath: warning.propertyPointer,
        message: warning.message,
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
      });
    }
    if (isObject(parsed)) {
      const inlineCandidates: Array<{
        step: Record<string, unknown>;
        stepPointer: string;
        label: string;
        /** The wrapper's place in the root queue, or undefined when it is not a queue step. */
        flatIndex?: number;
      }> = [];
      const parallelRanges: Array<{ startIndex: number; endIndex: number }> =
        [];
      let queueLength = 0;
      if (Array.isArray(parsed.steps)) {
        // Flattened numbering, as the loaded queue and its messages use.
        let stepNumber = 0;
        parsed.steps.forEach((step, index) => {
          const members =
            isObject(step) && Array.isArray(step.parallel)
              ? step.parallel.map((member, memberIndex) => ({
                  member,
                  stepPointer: `/steps/${index}/parallel/${memberIndex}`,
                }))
              : [{ member: step, stepPointer: `/steps/${index}` }];
          if (isObject(step) && Array.isArray(step.parallel)) {
            parallelRanges.push({
              startIndex: stepNumber,
              endIndex: stepNumber + members.length - 1,
            });
          }
          for (const { member, stepPointer } of members) {
            stepNumber += 1;
            if (isObject(member) && member.type === STEP_TYPES.WORKFLOW) {
              inlineCandidates.push({
                step: member,
                stepPointer,
                label: `Step ${stepNumber}`,
                flatIndex: stepNumber - 1,
              });
            }
          }
        });
        queueLength = stepNumber;
      }
      if (
        isObject(parsed.finalStep) &&
        parsed.finalStep.type === STEP_TYPES.WORKFLOW
      ) {
        inlineCandidates.push({
          step: parsed.finalStep,
          stepPointer: "/finalStep",
          label: "Final step",
        });
      }
      if (parsed.type === STEP_TYPES.WORKFLOW) {
        inlineCandidates.push({
          step: parsed,
          stepPointer: "",
          label: "Root workflow step",
        });
      }
      // A malformed inline definition fails every arm of the schema's oneOf,
      // so its own message goes ahead of that noise.
      const shapeIssues: WorkflowTextValidationIssue[] = [];
      for (const candidate of inlineCandidates) {
        // Closure only warns about unknown keys, so forbidden keys are errors
        // of their own, reported by the same call.
        for (const issue of this.validateInlineWorkflow(
          candidate.step as unknown as SubWorkflowStep,
          candidate.label,
          {
            stepPointer: candidate.stepPointer,
            outerTemplate: hasOwn(parsed, "_templateMeta"),
            allowEmptyDefinitions: allowEmptyInline,
            runFile,
            parentPosition:
              candidate.flatIndex !== undefined
                ? inlineParentPositionAt(candidate.flatIndex, parallelRanges)
                : candidate.stepPointer === "/finalStep"
                  ? inlineFinalParentPosition(queueLength)
                  : undefined,
          }
        )) {
          (issue.shape ? shapeIssues : issues).push({
            instancePath: issue.pointer,
            message: issue.message,
            severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
          });
        }
      }
      issues.unshift(...shapeIssues);
    }
    const conditionWarnings =
      validation.errors.length === 0
        ? [
            ...this.conditionReferenceWarnings(parsed),
            ...PromptFileParser.worktreeReferenceWarnings(parsed),
          ]
        : [];
    for (const warning of conditionWarnings) {
      issues.push({
        instancePath: warning.propertyPointer,
        message: warning.message,
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
      });
    }
    const uniqueIssues = new Map<string, WorkflowTextValidationIssue>();
    for (const issue of issues) {
      uniqueIssues.set(`${issue.instancePath}\0${issue.message}`, issue);
    }
    const emptyInlineWarnings =
      allowEmptyInline && isObject(parsed) && Array.isArray(parsed.steps)
        ? PromptFileParser.emptyInlineWorkflowWarnings(
            parsed.steps as WorkflowStep[],
            isObject(parsed.finalStep)
              ? (parsed.finalStep as unknown as WorkflowStep)
              : undefined
          )
        : [];
    const emptyStepWarnings = isObject(parsed)
      ? PromptFileParser.emptyStepWarnings(
          Array.isArray(parsed.steps) ? parsed.steps : [],
          parsed.finalStep
        )
      : [];
    // Editors read `issues`, so the unfinished-step findings go there too.
    for (const warning of [...emptyInlineWarnings, ...emptyStepWarnings]) {
      uniqueIssues.set(`${warning.propertyPointer}\0${warning.message}`, {
        instancePath: warning.propertyPointer,
        message: warning.message,
        severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
      });
    }
    return {
      parsed,
      issues: [...uniqueIssues.values()],
      warnings: [
        ...validation.warnings,
        ...emptyInlineWarnings,
        ...emptyStepWarnings,
        ...conditionWarnings,
      ],
    };
  }

  private conditionReferenceWarnings(
    parsed: unknown
  ): WorkflowValidationWarning[] {
    const warnings: WorkflowValidationWarning[] = [];
    const scopes = new Map<string, Pick<PromptFile, "conditions">>();
    visitInlineDefinitionBoundaries(parsed, "", ({ node, pointer, kind }) => {
      if (kind === INLINE_BOUNDARY_KINDS.DEFINITION) {
        scopes.set(
          pointer,
          pointer === ""
            ? {
                conditions: effectiveTemplateConditions(
                  node
                ) as PromptFile["conditions"],
              }
            : (node as Pick<PromptFile, "conditions">)
        );
      }
      const inlineAt = pointer.lastIndexOf("/workflow");
      const scope = scopes.get(
        inlineAt < 0 ? "" : pointer.slice(0, inlineAt + "/workflow".length)
      );
      if (
        scope &&
        node.type === STEP_TYPES.SCRIPT &&
        typeof node.use === "string"
      ) {
        const result = resolveScriptStepReference(
          scope,
          node as unknown as ScriptStepReference
        );
        if (!result.resolved) {
          warnings.push({
            code: WORKFLOW_VALIDATION_WARNING_CODES.CONDITION_PRESET_UNRESOLVED,
            message: result.message,
            propertyPointer: `${pointer}/use`,
          });
        }
      }
      const checkerScripts: Array<[unknown, string]> = [
        [node.script, `${pointer}/script`],
        [
          isObject(node.preCondition) ? node.preCondition.script : undefined,
          `${pointer}/preCondition/script`,
        ],
        [
          isObject(node.endCondition) ? node.endCondition.script : undefined,
          `${pointer}/endCondition/script`,
        ],
      ];
      if (
        kind === INLINE_BOUNDARY_KINDS.DEFINITION &&
        isObject(node.conditions)
      ) {
        for (const [presetName, preset] of Object.entries(node.conditions)) {
          checkerScripts.push([
            isObject(preset) ? preset.script : undefined,
            `${pointer}/conditions/${presetName.replace(/~/g, "~0").replace(/\//g, "~1")}/script`,
          ]);
        }
      }
      for (const [script, scriptPointer] of checkerScripts) {
        const problem =
          typeof script === "string"
            ? describeCheckerProblem(script)
            : undefined;
        if (problem) {
          warnings.push({
            code: WORKFLOW_VALIDATION_WARNING_CODES.UNKNOWN_BUILT_IN_CHECK,
            message: problem,
            propertyPointer: scriptPointer,
          });
        }
      }
      for (const field of ["preCondition", "endCondition"] as const) {
        const reference = node[field];
        if (!scope || !isObject(reference) || typeof reference.use !== "string")
          continue;
        const result = resolveAuthoredCondition(
          scope,
          reference as unknown as ConditionPresetReference,
          field,
          {
            defaultMaxRetries: ConfigurationUtils.getDefaultMaxRetries(),
          }
        );
        if (!result.resolved) {
          warnings.push({
            code: WORKFLOW_VALIDATION_WARNING_CODES.CONDITION_PRESET_UNRESOLVED,
            message: result.message,
            propertyPointer: `${pointer}/${field}`,
          });
        }
      }
    });
    return warnings;
  }

  /**
   * Warnings for `worktree: { use }` references that resolve nowhere, by the
   * scope rule of decision 4 (WORKTREE_PRESETS_UX_PLAN.md): the root (and a
   * root step file) uses its own `worktreePresets`; an inline definition's
   * root uses the catalog of the definition that contains it. The reference is
   * kept as written; it only fails where the worktree is prepared.
   */
  private static worktreeReferenceWarnings(
    parsed: unknown
  ): WorkflowValidationWarning[] {
    const warnings: WorkflowValidationWarning[] = [];
    const catalogs = new Map<string, unknown>();
    const inlineSuffix = `/${PROMPT_PROPERTIES.WORKFLOW_REF}`;
    visitInlineDefinitionBoundaries(parsed, "", ({ node, pointer, kind }) => {
      if (kind !== INLINE_BOUNDARY_KINDS.DEFINITION) return;
      catalogs.set(
        pointer,
        pointer === ""
          ? effectiveTemplateWorktreePresets(node)
          : node[PROMPT_PROPERTIES.WORKTREE_PRESETS]
      );
      const worktree = node[PROMPT_PROPERTIES.WORKTREE];
      if (!isWorktreePresetReference(worktree)) return;
      let scope = pointer;
      if (pointer !== "") {
        // `<container>/steps/N/workflow` (or `/parallel/M/workflow`,
        // `/finalStep/workflow`, a root step file's `/workflow`): the
        // container is the nearest enclosing definition.
        const stepPointer = pointer.slice(0, -inlineSuffix.length);
        const at = stepPointer.lastIndexOf(inlineSuffix);
        scope = at < 0 ? "" : stepPointer.slice(0, at + inlineSuffix.length);
      }
      const result = resolveWorktreePreset(
        isObject(catalogs.get(scope))
          ? (catalogs.get(scope) as WorktreePresets)
          : undefined,
        worktree
      );
      if (!result.resolved) {
        warnings.push({
          code: WORKFLOW_VALIDATION_WARNING_CODES.WORKTREE_PRESET_UNRESOLVED,
          message: result.message,
          propertyPointer: `${pointer}/${PROMPT_PROPERTIES.WORKTREE}`,
        });
      }
    });
    return warnings;
  }

  private assertSupportedWorkflowSchema(
    parsed: unknown,
    contentPath: string,
    format: string
  ): void {
    assertWritableSchema(
      PERSISTED_STORES.WORKFLOW_DEFINITION,
      parsed,
      `${path.basename(contentPath)} (${format})`
    );
  }

  /** Strictly validate first; only unknown-key closure failures can be warnings. */
  private validateSchemaAndGetWarnings(
    parsed: unknown
  ): WorkflowValidationWarning[] {
    const result = this.validateSchema(parsed);
    if (result.errors.length > 0) {
      throw this.schemaValidationError(result.errors);
    }
    return result.warnings;
  }

  private validateSchema(parsed: unknown): {
    errors: ErrorObject[];
    warnings: WorkflowValidationWarning[];
  } {
    if (!this.strictValidator || !this.relaxedValidator) {
      return { errors: [], warnings: [] };
    }

    if (this.strictValidator(parsed)) return { errors: [], warnings: [] };
    const originalErrors = [...(this.strictValidator.errors ?? [])];
    if (!this.relaxedValidator(parsed)) {
      return { errors: originalErrors, warnings: [] };
    }

    let scratch = structuredClone(parsed);
    const warnings: WorkflowValidationWarning[] = [];
    const validRootKeys = this.getValidKeysAtPointer(parsed, "", true);
    while (!this.strictValidator(scratch)) {
      const errors = [...(this.strictValidator.errors ?? [])];
      const candidates = new Map<string, ErrorObject>();
      for (const error of errors) {
        if (
          error.keyword !== "unevaluatedProperties" ||
          typeof error.params.unevaluatedProperty !== "string"
        ) {
          continue;
        }
        const propertyPath = PromptFileParser.joinPointer(
          error.instancePath,
          error.params.unevaluatedProperty
        );
        if (
          error.instancePath === "" &&
          validRootKeys.includes(error.params.unevaluatedProperty)
        ) {
          continue;
        }
        candidates.set(propertyPath, error);
      }

      const deepestFirst = [...candidates.entries()].sort(
        ([left], [right]) =>
          PromptFileParser.pointerDepth(right) -
          PromptFileParser.pointerDepth(left)
      );
      let removed = false;
      for (const [propertyPath, error] of deepestFirst) {
        const candidate = structuredClone(scratch);
        if (!PromptFileParser.deleteAtPointer(candidate, propertyPath)) {
          continue;
        }
        if (!this.relaxedValidator(candidate)) continue;

        const propertyName = String(error.params.unevaluatedProperty);
        warnings.push(
          this.createUnknownPropertyWarning(parsed, propertyPath, propertyName)
        );
        scratch = candidate;
        removed = true;
        break;
      }

      if (!removed) {
        return { errors, warnings };
      }
    }

    return { errors: [], warnings };
  }

  private schemaValidationError(errors: readonly ErrorObject[]): Error {
    const message = errors
      .map((error) => `${error.instancePath}: ${error.message}`)
      .join(", ");
    return new Error(`Validation failed: ${message}`);
  }

  private createUnknownPropertyWarning(
    original: unknown,
    propertyPointer: string,
    propertyName: string
  ): WorkflowValidationWarning {
    const parentPointer = propertyPointer.slice(
      0,
      propertyPointer.lastIndexOf("/")
    );
    const validKeys = this.getValidKeysAtPointer(original, parentPointer, true);
    const suggestion = PromptFileParser.nearestKey(
      propertyName,
      validKeys.filter((key) => key !== propertyName)
    );
    const suggestionText = suggestion ? ` Did you mean '${suggestion}'?` : "";
    return {
      code: WORKFLOW_VALIDATION_WARNING_CODES.UNKNOWN_PROPERTY,
      propertyPointer,
      message: `Unknown property '${propertyName}' at ${propertyPointer}.${suggestionText} It may also be a field from a newer ctrlyoke.`,
    };
  }

  private getValidKeysAtPointer(
    original: unknown,
    instancePointer: string,
    suggestionCandidatesOnly = false
  ): string[] {
    const target = PromptFileParser.getAtPointer(original, instancePointer);
    const defs = this.promptSchema?.$defs ?? {};
    let schemas: unknown[];
    if (instancePointer === "") {
      if (isObject(target) && hasOwn(target, "steps")) {
        schemas = [
          defs.executionProperties,
          defs.workflowOnlyProperties,
          this.promptSchema?.oneOf?.[1]?.allOf?.[2],
        ];
      } else if (suggestionCandidatesOnly) {
        const rootAlternatives = defs.singleStepRoot?.oneOf;
        schemas = [
          Array.isArray(rootAlternatives)
            ? rootAlternatives[isObject(target) ? stepSchemaIndex(target) : 0]
            : defs.singleStepRoot,
        ];
      } else {
        schemas = [defs.singleStepRoot];
      }
    } else if (instancePointer.endsWith("/_runtime")) {
      schemas = [defs.promptRuntimeMetadata];
    } else if (instancePointer.endsWith("/endCondition")) {
      schemas = [defs.endCondition];
    } else if (instancePointer.endsWith("/preCondition")) {
      schemas = [defs.preCondition];
    } else if (this.isInlineDefinitionPointer(original, instancePointer)) {
      schemas = this.inlineDefinitionSchemas(target, suggestionCandidatesOnly);
    } else if (isObject(target) && Array.isArray(target.parallel)) {
      schemas = [defs.parallelGroupItem];
    } else {
      // Keep the union for validation relaxation, but suggestions should only
      // include fields valid for the authored step kind.
      schemas =
        suggestionCandidatesOnly && isObject(target)
          ? [
              [defs.promptStep, defs.scriptStep, defs.subWorkflowStep][
                stepSchemaIndex(target)
              ],
            ]
          : [defs.workflowStep];
    }

    const propertySchemas = new Map<string, unknown[]>();
    // Only the schemas on the current composition path are guarded, so a
    // schema reached twice by different siblings still contributes both times.
    const activePath = new Set<unknown>();
    const visit = (schema: unknown): void => {
      if (!isObject(schema) || activePath.has(schema)) return;
      activePath.add(schema);
      const referenced = this.resolveLocalSchemaRef(schema.$ref);
      if (referenced !== undefined) visit(referenced);
      if (isObject(schema.properties)) {
        for (const [name, propertySchema] of Object.entries(
          schema.properties
        )) {
          const schemasForName = propertySchemas.get(name) ?? [];
          schemasForName.push(propertySchema);
          propertySchemas.set(name, schemasForName);
        }
      }
      for (const key of ["allOf", "anyOf", "oneOf"] as const) {
        const alternatives = schema[key];
        if (Array.isArray(alternatives)) alternatives.forEach(visit);
      }
      activePath.delete(schema);
    };
    schemas.forEach(visit);

    const isRemovedField = (propertySchema: unknown): boolean => {
      const visitedRefs = new Set<unknown>();
      let current = propertySchema;
      while (isObject(current) && !visitedRefs.has(current)) {
        visitedRefs.add(current);
        if (isObject(current.not) && Object.keys(current.not).length === 0) {
          return true;
        }
        current = this.resolveLocalSchemaRef(current.$ref);
      }
      return false;
    };

    const entries = [...propertySchemas.entries()];
    if (!suggestionCandidatesOnly) return entries.map(([name]) => name);
    return entries
      .filter(
        ([name, propertySchemasForName]) =>
          !name.startsWith("_") &&
          propertySchemasForName.some(
            (propertySchema) => !isRemovedField(propertySchema)
          )
      )
      .map(([name]) => name);
  }

  /**
   * True when the pointer addresses an inline sub-workflow definition (the
   * `workflow` object of a `type: workflow` step or definition) at any depth.
   * It is decided on the real instance path, so the recursive schema is never
   * expanded to find it.
   */
  private isInlineDefinitionPointer(
    original: unknown,
    instancePointer: string
  ): boolean {
    const target = workflowPathFromInstancePath(instancePointer, original);
    const { definitions } = locateWorkflowPath(target, original);
    return (
      definitions.length > 1 &&
      definitions[definitions.length - 1].length === target.length
    );
  }

  /**
   * The schemas that define the keys of an inline definition. An inline
   * definition is any authored workflow shape, so suggestions use the arm the
   * authored keys decide (a queue, a prompt, a script, a workflow step) and an
   * undecided object offers every arm.
   */
  private inlineDefinitionSchemas(
    target: unknown,
    suggestionCandidatesOnly: boolean
  ): unknown[] {
    const definition = this.promptSchema?.$defs?.inlineWorkflowDefinition;
    const arms: unknown[] = Array.isArray(definition?.anyOf)
      ? definition.anyOf
      : [];
    const armRefs = isObject(target)
      ? inlineDefinitionArmRefs(target)
      : undefined;
    if (!suggestionCandidatesOnly || armRefs === undefined) return [definition];
    const selected = arms.filter(
      (arm) =>
        isObject(arm) &&
        Array.isArray(arm.allOf) &&
        isObject(arm.allOf[0]) &&
        armRefs.includes(String(arm.allOf[0].$ref))
    );
    return selected.length > 0 ? selected : [definition];
  }

  /** The schema a local `#/...` `$ref` points at, or `undefined` for any other value. */
  private resolveLocalSchemaRef(ref: unknown): unknown {
    if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined;
    let referenced: any = this.promptSchema;
    for (const segment of ref
      .slice(2)
      .split("/")
      .map(PromptFileParser.unescapePointerSegment)) {
      referenced = referenced?.[segment];
    }
    return referenced;
  }

  private static getAtPointer(value: unknown, pointer: string): unknown {
    if (pointer === "") return value;
    const segments = pointer
      .replace(/^\//, "")
      .split("/")
      .map(PromptFileParser.unescapePointerSegment);
    let current: any = value;
    for (const segment of segments) current = current?.[segment];
    return current;
  }

  private static nearestKey(
    key: string,
    candidates: readonly string[]
  ): string | undefined {
    let nearest: string | undefined;
    let nearestDistance = Number.POSITIVE_INFINITY;
    const maximumDistance = Math.max(2, Math.floor(key.length / 3));
    for (const candidate of candidates) {
      const distance = PromptFileParser.editDistance(key, candidate);
      if (
        distance < nearestDistance ||
        (distance === nearestDistance && candidate < (nearest ?? ""))
      ) {
        nearest = candidate;
        nearestDistance = distance;
      }
    }
    return nearestDistance <= maximumDistance ? nearest : undefined;
  }

  private static editDistance(left: string, right: string): number {
    const row = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let leftIndex = 1; leftIndex <= left.length; leftIndex++) {
      let previousDiagonal = row[0];
      row[0] = leftIndex;
      for (let rightIndex = 1; rightIndex <= right.length; rightIndex++) {
        const previous = row[rightIndex];
        row[rightIndex] = Math.min(
          row[rightIndex] + 1,
          row[rightIndex - 1] + 1,
          previousDiagonal +
            (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1)
        );
        previousDiagonal = previous;
      }
    }
    return row[right.length];
  }

  private static joinPointer(parent: string, key: string): string {
    return `${parent}/${PromptFileParser.escapePointerSegment(key)}`;
  }

  private static pointerDepth(pointer: string): number {
    return pointer === "" ? 0 : pointer.split("/").length - 1;
  }

  private static deleteAtPointer(value: unknown, pointer: string): boolean {
    const segments = pointer
      .replace(/^\//, "")
      .split("/")
      .map(PromptFileParser.unescapePointerSegment);
    const property = segments.pop();
    if (property === undefined) return false;
    let parent: any = value;
    for (const segment of segments) parent = parent?.[segment];
    if (!isObject(parent) || !hasOwn(parent, property)) return false;
    return delete parent[property];
  }

  private static escapePointerSegment(segment: string): string {
    return segment.replace(/~/g, "~0").replace(/\//g, "~1");
  }

  private static unescapePointerSegment(segment: string): string {
    return segment.replace(/~1/g, "/").replace(/~0/g, "~");
  }

  private async parseMarkdownPromptFrom(
    filePath: string,
    readContent: () => Promise<string>
  ): Promise<ParsedPromptFile | null> {
    try {
      const content = await readContent();

      const frontmatterSplit = splitMarkdownFrontmatter(content);
      let description: unknown;
      let workflowName: unknown;
      if (frontmatterSplit) {
        const frontmatterText = frontmatterSplit.frontmatter;
        const frontmatter = loadYamlDocument(frontmatterText, {
          filename: filePath,
          schema: WORKFLOW_YAML_SCHEMA,
        });
        if (
          frontmatter !== null &&
          frontmatter !== undefined &&
          (typeof frontmatter !== "object" || Array.isArray(frontmatter))
        ) {
          throw new Error(
            "Markdown frontmatter must contain a YAML mapping or null"
          );
        }
        const validation = this.validateWorkflowBeforeNormalization(
          frontmatter,
          filePath,
          "Markdown frontmatter",
          true
        );
        if (isObject(frontmatter)) {
          const fields = validation.parsed as Record<string, unknown>;
          description = fields.description;
          workflowName = fields.name;
        }
      }

      const promptText = getPromptMarkdownText(content);
      const name = frontmatterDisplayName(description);
      const displayName = frontmatterDisplayName(workflowName);

      if (!promptText) {
        throw new Error("Prompt file is empty");
      }

      return PromptFileParser.withWarnings(
        {
          schemaVersion:
            CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.WORKFLOW_DEFINITION],
          ...(displayName ? { name: displayName } : {}),
          steps: [
            {
              ...(name ? { name } : {}),
              prompt: promptText,
              // Properties omitted will be undefined - global setting used at execution time
            },
          ],
        },
        []
      );
    } catch (error) {
      if (isNewerSchemaError(error)) {
        this.lastNewerSchemaError = error;
        emitUserFeedback(this.userFeedbackSink, {
          severity: USER_FEEDBACK_SEVERITY.ERROR,
          message: error.message,
          action: USER_FEEDBACK_ACTIONS.UPDATE_EXTENSION,
        });
        return null;
      }
      this.lastParseError = toError(error);
      Log.debug(
        `[PromptFileParser] Failed to read markdown prompt file ${filePath}`
      );
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `ctrlyoke: Failed to read ${path.basename(filePath)}: ${error}`,
        undefined,
        error
      );
      return null;
    }
  }

  private static withWarnings(
    workflow: PromptFile,
    warnings: WorkflowValidationWarning[],
    outerTemplate = false
  ): ParsedPromptFile {
    const parsedFile = { ...workflow } as ParsedPromptFile;
    // Parser diagnostics are part of the parse result, not workflow data. Keep
    // them accessible to callers without letting object spreads persist them.
    Object.defineProperty(parsedFile, "outerTemplate", {
      value: outerTemplate,
      enumerable: false,
    });
    Object.defineProperty(parsedFile, "warnings", {
      value: warnings,
      enumerable: false,
    });
    return parsedFile;
  }

  /** Validate file references early while retaining the authored prompt value. */
  private async validatePromptReference(
    promptValue: string,
    promptFilePath: string
  ): Promise<string> {
    const resolver = this.createPromptFileResolver();

    await resolver.validatePromptReference(promptValue, promptFilePath);
    return promptValue;
  }

  private createPromptFileResolver(): PromptFileResolver {
    const trustedRoots = this.platform?.getWorkspaceRoots();
    return new PromptFileResolver({
      workspaceRoot: this.platform?.getWorkspaceRoot(),
      namedRoots: this.platform?.getNamedWorkspaceRoots() ?? [],
      trustedRoots: trustedRoots?.length ? trustedRoots : undefined,
      approvedExternalRoots: this.platform?.getApprovedExternalFileRoots?.(
        this.platform?.getWorkspaceRoot()
      ),
    });
  }

  /**
   * Normalize prompt file to consistent format
   * Resolves any prompt values that are file paths to their content
   *
   * @param parsed The parsed JSON content
   * @param promptFilePath Path to the prompt file (for relative path resolution)
   */
  private async normalizePromptFile(
    parsed: any,
    promptFilePath: string
  ): Promise<PromptFile> {
    const rootStepType = getStepType(parsed);
    switch (rootStepType) {
      case STEP_TYPES.SCRIPT: {
        if (typeof parsed.script !== "string") break;
        const promptFile: PromptFile = {
          steps: [buildScriptStepFromSource(parsed)],
        };
        copyWorkflowLevelProperties(parsed, promptFile);
        return promptFile;
      }
      case STEP_TYPES.PROMPT:
        break;
      case STEP_TYPES.WORKFLOW: {
        const step = await this.buildSubWorkflowStep(parsed, promptFilePath);
        const promptFile: PromptFile = { steps: [step] };
        copyWorkflowLevelProperties(parsed, promptFile);
        return promptFile;
      }
      default:
        assertNever(rootStepType);
    }

    // Handle single prompt format
    if (parsed.prompt && typeof parsed.prompt === "string") {
      const promptValue = await this.validatePromptReference(
        parsed.prompt,
        promptFilePath
      );

      // Build PromptFile with workflow-level properties and single prompt
      const promptFile: PromptFile = {
        steps: [buildPromptStepFromSource(promptValue, parsed)],
      };

      // Copy workflow-level properties (if present)
      copyWorkflowLevelProperties(parsed, promptFile);

      return promptFile;
    }

    // Handle multiple prompts format
    if (parsed.steps && Array.isArray(parsed.steps)) {
      const resolvedItems: ResolvedParallelItem[] = [];
      let resolvedStepCount = 0;

      for (const item of parsed.steps) {
        if (isParallelItemSource(item)) {
          const { members, failFast } = readParallelItem(
            item,
            resolvedStepCount + 1
          );
          const resolvedMembers: WorkflowStep[] = await Promise.all(
            members.map((member) =>
              this.buildNormalizedStep(member, promptFilePath)
            )
          );
          resolvedItems.push({
            parallel: resolvedMembers,
            failFast,
          });
          resolvedStepCount += resolvedMembers.length;
          continue;
        }

        resolvedItems.push(
          await this.buildNormalizedStep(item, promptFilePath)
        );
        resolvedStepCount += 1;
      }

      // Root `parallelGroups` and authored `parallel:` items are mutually
      // exclusive (`validateAuthoredParallelStructure` rejects a file carrying
      // both).
      const queue = normalizeQueueItems(parsed, resolvedItems);
      const rawFinalStep = parsed.finalStep;
      const finalStep = rawFinalStep
        ? await this.buildNormalizedStep(rawFinalStep, promptFilePath)
        : undefined;
      return buildMultiStepPromptFile(parsed, queue, finalStep);
    }

    throw new Error("Invalid prompt file format");
  }

  /**
   * Validate authored-only parallel syntax before AJV so structural errors
   * remain specific instead of being reduced to a oneOf failure.
   */
  private validateAuthoredParallelStructure(parsed: unknown): void {
    if (!isObject(parsed)) {
      return;
    }

    if (hasOwn(parsed, "parallel")) {
      throw new WorkflowStructureValidationError(
        "`parallel` is only accepted as an item of the root `steps` array",
        "/parallel"
      );
    }

    const finalStep = parsed.finalStep;
    if (isObject(finalStep) && hasOwn(finalStep, "parallel")) {
      throw new WorkflowStructureValidationError(
        "finalStep cannot be parallel",
        "/finalStep/parallel"
      );
    }

    if (!Array.isArray(parsed.steps)) {
      return;
    }

    const authoredGroups = parsed.steps.filter(
      (item): item is Record<string, unknown> =>
        isObject(item) && hasOwn(item, "parallel")
    );
    if (authoredGroups.length > 0 && parsed.parallelGroups !== undefined) {
      throw new WorkflowStructureValidationError(
        "A workflow cannot contain both `parallel:` items and root `parallelGroups`",
        "/parallelGroups"
      );
    }

    parsed.steps.forEach((item, stepIndex) => {
      if (!isObject(item) || !hasOwn(item, "parallel")) {
        return;
      }
      if (!Array.isArray(item.parallel)) {
        throw new WorkflowStructureValidationError(
          `Step ${stepIndex + 1}: parallel must be an array`,
          `/steps/${stepIndex}/parallel`
        );
      }
      if (item.parallel.length < 2) {
        throw new WorkflowStructureValidationError(
          `Step ${stepIndex + 1}: parallel must contain at least two steps`,
          `/steps/${stepIndex}/parallel`
        );
      }
      item.parallel.forEach((member, memberIndex) => {
        if (isObject(member) && hasOwn(member, "parallel")) {
          throw new WorkflowStructureValidationError(
            `Step ${stepIndex + 1}: parallel member ${memberIndex + 1} cannot be a nested parallel container`,
            `/steps/${stepIndex}/parallel/${memberIndex}/parallel`
          );
        }
        if (!this.isParallelMemberSource(member)) {
          throw new WorkflowStructureValidationError(
            `Step ${stepIndex + 1}: parallel member ${memberIndex + 1} must be a prompt, script or workflow step`,
            `/steps/${stepIndex}/parallel/${memberIndex}`
          );
        }
      });
    });
  }

  /** Prompt, script and sub-workflow steps can be parallel members (P1). */
  private isParallelMemberSource(source: unknown): boolean {
    if (!isObject(source)) {
      return false;
    }
    if (
      source.type !== undefined &&
      source.type !== STEP_TYPES.PROMPT &&
      source.type !== STEP_TYPES.SCRIPT &&
      source.type !== STEP_TYPES.WORKFLOW
    ) {
      return false;
    }
    const sourceType = getStepType(source);
    switch (sourceType) {
      case STEP_TYPES.SCRIPT:
        return true;
      case STEP_TYPES.PROMPT:
        return typeof source.prompt === "string";
      case STEP_TYPES.WORKFLOW:
        return true;
      default:
        return assertNever(sourceType);
    }
  }

  private async buildNormalizedStep(
    source: Record<string, any>,
    promptFilePath: string
  ): Promise<WorkflowStep> {
    const sourceType = getStepType(source);
    switch (sourceType) {
      case STEP_TYPES.SCRIPT:
        return buildScriptStepFromSource(source);
      case STEP_TYPES.WORKFLOW:
        return this.buildSubWorkflowStep(source, promptFilePath);
      case STEP_TYPES.PROMPT: {
        const promptValue = await this.validatePromptReference(
          source.prompt,
          promptFilePath
        );
        return buildPromptStepFromSource(promptValue, source);
      }
      default:
        return assertNever(sourceType);
    }
  }

  private async buildSubWorkflowStep(
    source: Record<string, unknown>,
    promptFilePath: string
  ): Promise<WorkflowStep> {
    if (typeof source.workflow !== "string") {
      const invalid = describeInvalidInlineSubWorkflowDefinition(
        source.workflow
      );
      if (invalid) {
        throw new Error(invalid);
      }
      const inlineStep = source.workflow as InlineSubWorkflowDefinition;
      if (
        !isMultiStepInlineDefinition(inlineStep) &&
        isPromptStep(inlineStep)
      ) {
        await this.validatePromptReference(inlineStep.prompt, promptFilePath);
      }
      return buildSubWorkflowStepFromSource(source);
    }
    if (source.workflow.trim() === "") {
      throw new Error("Sub-workflow step requires a non-empty workflow path");
    }
    const resolution = await this.createPromptFileResolver().resolvePath(
      source.workflow,
      promptFilePath
    );
    if (resolution.status !== PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED) {
      const reason = (() => {
        switch (resolution.status) {
          case PROMPT_FILE_RESOLUTION_STATUSES.MISSING:
            return "could not be found";
          case PROMPT_FILE_RESOLUTION_STATUSES.UNREADABLE:
            return `could not be read: ${getErrorMessage(resolution.error)}`;
          default:
            return assertNever(resolution);
        }
      })();
      throw new Error(
        `Sub-workflow file reference "${source.workflow}" ${reason}`
      );
    }
    return buildSubWorkflowStepFromSource(source);
  }

  private getParallelReferenceIssues(
    items: WorkflowStep[],
    parallelGroups: ParallelGroupDefinition[],
    workflowProperties?: ParallelValidationProperties
  ): ParallelSiblingReferenceIssue[] {
    return getParallelSiblingReferenceIssues(
      items,
      parallelGroups,
      workflowProperties
    );
  }

  /**
   * Discover prompt files in workspace
   */
  async discoverPromptFiles(workspaceFolderPath: string): Promise<string[]> {
    const promptsDirPath = path.join(
      workspaceFolderPath,
      PATH_CONSTANTS.CTRLYOKE_DIR
    );

    try {
      const files = await this.findPromptFilesRecursive(promptsDirPath);
      return files;
    } catch (error) {
      Log.trace(
        `[PromptFileParser] ctrlyoke: Prompts directory ${promptsDirPath} not found or inaccessible`
      );
      return [];
    }
  }

  /**
   * Recursively find prompt files
   */
  private async findPromptFilesRecursive(dir: string): Promise<string[]> {
    const files: string[] = [];

    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          const subFiles = await this.findPromptFilesRecursive(fullPath);
          files.push(...subFiles);
        } else if (this.isPromptFile(entry.name)) {
          files.push(fullPath);
        }
      }
    } catch (error) {
      // Directory might not exist or be accessible, ignore
    }

    return files;
  }

  /**
   * Check if file is a prompt file based on extension
   */
  private isPromptFile(filename: string): boolean {
    return (
      filename.endsWith(".ctrlyoke.json") ||
      filename.endsWith(".ctrlyoke.yaml") ||
      filename.endsWith(".ctrlyoke.yml") ||
      filename.endsWith(".prompt.md")
    );
  }

  /**
   * Every script comparison a step can carry, with the RFC 6901 pointer prefix
   * that locates it. `preCondition` is nullable (explicitly disabled), so the
   * object check is load-bearing rather than defensive.
   */
  private static scriptComparisonSites(
    step: WorkflowStep,
    stepPointer: string
  ): { config: ScriptProperties; pointer: string }[] {
    // A script step *is* the comparison; only a prompt step wraps one in a
    // pre/end condition, and the two shapes are disjoint.
    if (isScriptStep(step)) {
      // A preset reference has no comparison of its own.
      return isScriptStepReference(step)
        ? []
        : [{ config: step, pointer: stepPointer }];
    }
    if (!isPromptStep(step)) return [];

    const sites: { config: ScriptProperties; pointer: string }[] = [];
    if (step.endCondition && !("use" in step.endCondition)) {
      sites.push({
        config: step.endCondition,
        pointer: `${stepPointer}/endCondition`,
      });
    }
    if (step.preCondition && !("use" in step.preCondition)) {
      sites.push({
        config: step.preCondition,
        pointer: `${stepPointer}/preCondition`,
      });
    }
    return sites;
  }

  /** Non-blocking findings for one step's script comparisons. */
  private static scriptComparisonWarnings(
    step: WorkflowStep,
    stepPointer: string,
    stepLabel: string
  ): WorkflowValidationWarning[] {
    return PromptFileParser.scriptComparisonSites(step, stepPointer)
      .filter(({ config }) => isComparisonIncomplete(config))
      .map(({ config, pointer }) => ({
        code: WORKFLOW_VALIDATION_WARNING_CODES.SCRIPT_COMPARISON_INCOMPLETE,
        message: `${stepLabel}: ${describeIncompleteComparison(config)}`,
        propertyPointer: `${pointer}/expected`,
      }));
  }

  /**
   * Non-blocking findings for `$parent:` reads in a root file. The file may
   * only ever run as a child step, so this is a warning, not an error.
   * Definitions inline in a step own their `$parent:` references and are not
   * scanned.
   */
  private static parentReferenceWarnings(
    items: readonly WorkflowStep[],
    finalStep: WorkflowStep | null | undefined,
    workflowPriorContext: unknown
  ): WorkflowValidationWarning[] {
    const warnings: WorkflowValidationWarning[] = [];
    const warn = (label: string, pointer: string, reads: string[]) => {
      if (reads.length === 0) return;
      warnings.push({
        code: WORKFLOW_VALIDATION_WARNING_CODES.PARENT_REFERENCE_IN_ROOT_FILE,
        message: `${label}: ${reads.join(", ")} read${reads.length === 1 ? "s" : ""} the parent workflow's output, which only exists when this file runs as a child step`,
        propertyPointer: pointer,
      });
    };
    const reads = stepParentOutputReads;
    if (isParentPriorContext(workflowPriorContext)) {
      warn("Workflow", "/priorContext", [
        `priorContext: ${JSON.stringify(workflowPriorContext)}`,
      ]);
    }
    items.forEach((item, index) =>
      warn(`Step ${index + 1}`, `/steps/${index}`, reads(item))
    );
    if (finalStep) warn("Final step", "/finalStep", reads(finalStep));
    return warnings;
  }

  /**
   * Validate workflow steps for execution.
   *
   * `finalStep` participates in the emptiness check only: a final-step-only
   * workflow has no queued steps by design (its final step appends them at
   * runtime), so passing it keeps that shape valid. It is still scanned for
   * warnings, which describe what will happen rather than whether it can run.
   */
  validateWorkflowSteps(
    items: WorkflowStep[],
    options?: StepValidationOptions
  ): WorkflowValidationResult {
    const { issues, warnings } = this.collectStepValidation(items, options);
    const errors = issues.map((issue) => issue.message);
    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
  }

  /**
   * Validate the inline definition of a workflow step. See
   * {@link inlineWorkflowIssues}, which wraps this for callers without a parser.
   */
  validateInlineWorkflow(
    step: SubWorkflowStep,
    label: string,
    options: InlineWorkflowValidationOptions = {}
  ): InlineWorkflowIssue[] {
    const stepPointer = options.stepPointer ?? "";
    const forbiddenKeys = inlineForbiddenKeyIssues(
      step,
      stepPointer,
      options.outerTemplate,
      options.runFile
    ).map(({ pointer, message }) => ({
      pointer,
      message: `${label}: ${message}`,
      shape: true,
    }));
    if (typeof step.workflow === "string") {
      // A file step has no inline definition; in a run file its recorded
      // snapshot is validated as a workflow of its own.
      const snapshotIssues = options.runFile
        ? this.snapshotDefinitionIssues(
            step,
            stepPointer,
            new Set(),
            options.allowEmptyDefinitions
          )
        : [];
      return [
        ...snapshotIssues.map((issue) => {
          const { pointer, message, shape } = scopeInlineIssue(label, issue);
          return { pointer, message, shape };
        }),
        ...forbiddenKeys,
      ];
    }
    const definitionIssues = this.inlineDefinitionIssues(
      step.workflow,
      `${stepPointer}/${PROMPT_PROPERTIES.WORKFLOW_REF}`,
      new Set(),
      options.parentPosition,
      options.allowEmptyDefinitions,
      options.runFile
    ).map((issue) => {
      const { pointer, message, shape } = scopeInlineIssue(label, issue);
      return { pointer, message, shape };
    });
    return [...definitionIssues, ...forbiddenKeys];
  }

  /**
   * The findings for one inline definition and, below it, every nested one,
   * each in the frame of the definition it was raised in. Forbidden keys are
   * the caller's, because their walker already covers the whole tree.
   */
  private inlineDefinitionIssues(
    definition: unknown,
    pointer: string,
    ancestors: Set<object>,
    parentPosition?: InlineParentPosition,
    allowEmpty?: boolean,
    runFile?: boolean,
    fileSnapshot = false
  ): InlineDefinitionIssue[] {
    const malformed = (message: string): InlineDefinitionIssue[] => [
      { pointer, message, shape: true, stepScoped: false },
    ];
    const invalid = describeInvalidInlineSubWorkflowDefinition(definition);
    if (invalid) return malformed(invalid);
    if (!isObject(definition) || ancestors.has(definition)) {
      return malformed("Inline workflow definition cannot contain itself");
    }
    const authored = definition as unknown as AuthoredInlineWorkflowDefinition;
    const sites = inlineStepSites(authored, pointer);
    const singleStep = !isMultiStepInlineDefinition(authored);

    // Nested definitions first: a malformed one is reported where it sits,
    // not as a failure of the definition that normalizes around it.
    const nestedIssues: InlineDefinitionIssue[] = [];
    ancestors.add(definition);
    const visitNested = (site: InlineStepSite, locator: string) => {
      if (!isObject(site.node) || site.node.type !== STEP_TYPES.WORKFLOW) {
        return;
      }
      const nested =
        typeof site.node.workflow === "string"
          ? runFile
            ? this.snapshotDefinitionIssues(
                site.node,
                site.pointer,
                ancestors,
                allowEmpty
              )
            : []
          : this.inlineDefinitionIssues(
              site.node.workflow,
              `${site.pointer}/${PROMPT_PROPERTIES.WORKFLOW_REF}`,
              ancestors,
              site.position,
              allowEmpty,
              runFile
            );
      for (const issue of nested) {
        nestedIssues.push(scopeInlineIssue(locator, issue));
      }
    };
    sites.steps.forEach((site, index) =>
      visitNested(site, `Step ${index + 1}`)
    );
    visitNested(sites.finalStep, "Final step");
    ancestors.delete(definition);
    if (nestedIssues.some((issue) => issue.shape)) return nestedIssues;

    let promptFile;
    try {
      promptFile = normalizeInlineWorkflowDefinition(authored, {
        fileSnapshot,
      }).promptFile;
    } catch (error) {
      if (error instanceof ParallelSiblingReferenceError) {
        return [
          ...error.issues.map(({ stepIndex, message }) => ({
            pointer: sites.steps[stepIndex]?.pointer ?? pointer,
            message,
            shape: false,
            stepScoped: true,
          })),
          ...nestedIssues,
        ];
      }
      return malformed(getErrorMessage(error));
    }
    const issues: InlineDefinitionIssue[] = [];
    // A lone step was never checked for content here; only its references.
    if (!singleStep) {
      const content = this.collectStepValidation(promptFile.steps, {
        finalStep: promptFile.finalStep,
        parallelGroups: promptFile.parallelGroups,
        workflowProperties: promptFile,
        inlineDefinitions: false,
        allowEmptyInline: allowEmpty,
        allowEmptySteps: allowEmpty,
      });
      for (const { message, stepIndex } of content.issues) {
        issues.push({
          pointer:
            stepIndex === undefined
              ? pointer
              : (sites.steps[stepIndex]?.pointer ?? pointer),
          message,
          shape: false,
          stepScoped: stepIndex !== undefined,
        });
      }
    }
    issues.push(
      ...getInlineReferenceBoundIssues({
        steps: promptFile.steps,
        finalStep: promptFile.finalStep,
        parallelGroups: promptFile.parallelGroups,
        stepPointers: sites.steps.map((site) => site.pointer),
        finalStepPointer: sites.finalStep.pointer,
        singleStep,
        parentPosition,
      }).map(({ pointer: issuePointer, message, stepScoped }) => ({
        pointer: issuePointer,
        message,
        shape: false,
        stepScoped,
      })),
      ...nestedIssues
    );
    return issues;
  }

  /**
   * The findings for the `resolvedWorkflow.definition` of a file wrapper in a
   * run file, as a workflow of its own (empty when it has none).
   */
  private snapshotDefinitionIssues(
    wrapper: object,
    wrapperPointer: string,
    ancestors: Set<object>,
    allowEmpty?: boolean
  ): InlineDefinitionIssue[] {
    const snapshot = isObject(wrapper)
      ? wrapper[PROMPT_PROPERTIES.RESOLVED_WORKFLOW]
      : undefined;
    if (!isObject(snapshot)) return [];
    const definition = snapshot[PROMPT_PROPERTIES.SNAPSHOT_DEFINITION];
    if (!isObject(definition)) return [];
    return this.inlineDefinitionIssues(
      definition,
      `${wrapperPointer}/${PROMPT_PROPERTIES.RESOLVED_WORKFLOW}/${PROMPT_PROPERTIES.SNAPSHOT_DEFINITION}`,
      ancestors,
      undefined,
      allowEmpty,
      true,
      true
    );
  }

  private collectStepValidation(
    items: WorkflowStep[],
    options?: StepValidationOptions
  ): { issues: StepValidationIssue[]; warnings: WorkflowValidationWarning[] } {
    const errors: StepValidationIssue[] = [];
    const warnings: WorkflowValidationWarning[] = [];
    const checkInline = options?.inlineDefinitions !== false;
    const rejectStep = (stepIndex: number | undefined, message: string) =>
      errors.push({ stepIndex, message });
    // An enabled prompt or inline script with no text is an unfinished step.
    // Every file loads it with a warning, as it does an empty inline workflow
    // (`emptyStepWarnings` raises it once, from the parse path), and a launch
    // refuses it by name. A caller that leaves `allowEmptySteps` unset (a
    // direct `validateWorkflowSteps`) still rejects it. A disabled step is
    // never an error. An empty script `use` is a broken reference and always is.
    const allowEmptySteps = options?.allowEmptySteps ?? options?.workingFile;
    const rejectEmptyStep = (
      step: WorkflowStep,
      stepIndex: number | undefined,
      message: string
    ) => {
      if (!isUnfinishedStep(step) || allowEmptySteps) return;
      errors.push({ stepIndex, message });
    };

    if (
      !options?.allowEmptyInline &&
      !hasExecutableSteps({ steps: items, finalStep: options?.finalStep })
    ) {
      errors.push({ message: "No steps found" });
    }

    if (options?.workingFile) {
      warnings.push(
        ...PromptFileParser.emptyInlineWorkflowWarnings(
          items ?? [],
          options.finalStep
        )
      );
    }

    const stepLimitWarning = this.getStepLimitWarning(
      items.length,
      options?.workflowProperties?.maxSteps,
      options?.globalMaxSteps
    );
    if (stepLimitWarning) warnings.push(stepLimitWarning);
    if (options?.warnOnParentReferences) {
      warnings.push(
        ...PromptFileParser.parentReferenceWarnings(
          items ?? [],
          options.finalStep,
          options.workflowProperties?.priorContext
        )
      );
    }

    if (options?.parallelGroups !== undefined) {
      try {
        normalizeParallelGroupTopology({
          steps: items,
          parallelGroups: options.parallelGroups,
        });
      } catch (error) {
        errors.push({ message: getErrorMessage(error) });
      }
      errors.push(
        ...this.getParallelReferenceIssues(
          items,
          options.parallelGroups,
          options.workflowProperties
        )
      );
    }

    (items ?? []).forEach((item, index) => {
      warnings.push(
        ...PromptFileParser.scriptComparisonWarnings(
          item,
          `/steps/${index}`,
          `Step ${index + 1}`
        )
      );

      if (isSubWorkflowStep(item)) {
        // A file step has no definition to check; this still refuses a
        // `resolvedWorkflow` it carries outside a run file.
        if (checkInline) {
          errors.push(
            ...formatInlineIssuesAsErrors(
              this.validateInlineWorkflow(item, `Step ${index + 1}`, {
                outerTemplate: options?.outerTemplate,
                allowEmptyDefinitions: options?.workingFile,
                runFile: options?.runFile,
                parentPosition: inlineParentPositionAt(
                  index,
                  options?.parallelGroups
                ),
              })
            ).map((message) => ({ stepIndex: index, message }))
          );
        }
        if (typeof item.workflow !== "string") return;
      }

      // Script steps only require a non-empty script field
      if (isScriptStep(item)) {
        if (isScriptStepReference(item)) {
          if (!item.use || item.use.trim().length === 0) {
            rejectStep(index, `Step ${index + 1}: Empty script command`);
          }
        } else {
          rejectEmptyStep(
            item,
            index,
            `Step ${index + 1}: Empty script command`
          );
        }
        return;
      }

      if (!isPromptStep(item)) return;

      rejectEmptyStep(item, index, `Prompt ${index + 1}: Empty prompt text`);

      if (item.endCondition && !("use" in item.endCondition)) {
        if (!item.endCondition.script) {
          rejectStep(
            index,
            `Prompt ${index + 1}: End condition missing script path`
          );
        }
        // `expected` is optional — omitting it means "pass when the script
        // exits 0". A leftover `returns` is named explicitly so the rename is
        // obvious rather than silently dropping the author's comparison.
        if ("returns" in item.endCondition) {
          rejectStep(
            index,
            `Prompt ${index + 1}: End condition \`returns\` was renamed to \`expected\`; omit it entirely to pass on exit code 0`
          );
        }
      }
    });

    if (options?.finalStep) {
      const finalStep = options.finalStep;
      const emptyField = emptyStepField(finalStep);
      if (emptyField) {
        rejectEmptyStep(
          finalStep,
          undefined,
          EMPTY_FINAL_STEP_MESSAGES[emptyField]
        );
      } else if (
        "use" in finalStep &&
        (typeof finalStep.use !== "string" || finalStep.use.trim().length === 0)
      ) {
        // An empty script reference is a broken reference, never unfinished.
        rejectStep(undefined, "Final step: Empty script command");
      }
      warnings.push(
        ...PromptFileParser.scriptComparisonWarnings(
          options.finalStep,
          "/finalStep",
          "Final step"
        )
      );
      if (checkInline && isSubWorkflowStep(options.finalStep)) {
        errors.push(
          ...formatInlineIssuesAsErrors(
            this.validateInlineWorkflow(options.finalStep, "Final step", {
              outerTemplate: options.outerTemplate,
              allowEmptyDefinitions: options.workingFile,
              runFile: options.runFile,
              parentPosition: inlineFinalParentPosition(items.length),
            })
          ).map((message) => ({ message }))
        );
      }
    }

    return { issues: errors, warnings };
  }

  /**
   * One `EMPTY_STEP` warning per enabled prompt or inline script step with no
   * text yet (`UNRESOLVED_STEP_PRESET` instead for a step preset reference that
   * could not be expanded), for a working file's load: the queue, the `finalStep` and, at any
   * depth, the steps of multi-step inline definitions. This is the single
   * place the warning is raised; `collectStepValidation` only decides whether
   * an empty step is an error. `items` is the authored list, so a `parallel:`
   * item contributes its members at their flat 1-based numbers. A
   * single-step inline shorthand is not content-validated and is skipped, and
   * an empty script *reference* is a broken reference, left to the error path.
   */
  private static emptyStepWarnings(
    items: readonly unknown[],
    finalStep?: unknown
  ): WorkflowValidationWarning[] {
    const warnings: WorkflowValidationWarning[] = [];
    /** Each queue member with its number-order and JSON pointer, parallel members flattened. */
    const queueMembers = (
      entries: readonly unknown[] | undefined,
      pointer: string
    ): Array<{ member: unknown; memberPointer: string }> =>
      (entries ?? []).flatMap((entry, entryIndex) =>
        isObject(entry) && Array.isArray(entry.parallel)
          ? entry.parallel.map((member, memberIndex) => ({
              member,
              memberPointer: `${pointer}/steps/${entryIndex}/parallel/${memberIndex}`,
            }))
          : [{ member: entry, memberPointer: `${pointer}/steps/${entryIndex}` }]
      );
    const visitStep = (step: unknown, label: string, pointer: string): void => {
      if (!isObject(step)) return;
      if (isUnfinishedStep(step)) {
        const unresolved = unresolvedPresetReason(step);
        warnings.push(
          unresolved === undefined
            ? {
                code: WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_STEP,
                message: `${label} is empty, so this workflow can't run until it is written or disabled`,
                propertyPointer: pointer,
              }
            : {
                code: WORKFLOW_VALIDATION_WARNING_CODES.UNRESOLVED_STEP_PRESET,
                message: `${label} can't be used, so this workflow can't run until it is fixed or disabled: ${unresolved}`,
                propertyPointer: pointer,
              }
        );
        return;
      }
      const definition = step.workflow;
      if (
        step.type !== STEP_TYPES.WORKFLOW ||
        typeof definition === "string" ||
        !isObject(definition)
      ) {
        return;
      }
      const authored =
        definition as unknown as AuthoredInlineWorkflowDefinition;
      if (!isMultiStepInlineDefinition(authored)) return;
      visitDefinition(authored, `${label} → inline`, `${pointer}/workflow`);
    };
    const visitDefinition = (
      definition: MultiStepInlineDefinition,
      labelPrefix: string,
      pointer: string
    ): void => {
      queueMembers(definition.steps, pointer).forEach(
        ({ member, memberPointer }, index) =>
          visitStep(member, `${labelPrefix} Step ${index + 1}`, memberPointer)
      );
      visitStep(
        definition.finalStep,
        `${labelPrefix} Final step`,
        `${pointer}/finalStep`
      );
    };
    queueMembers(items, "").forEach(({ member, memberPointer }, index) =>
      visitStep(member, `Step ${index + 1}`, memberPointer)
    );
    visitStep(finalStep, "Final step", "/finalStep");
    return warnings;
  }

  /**
   * One warning per inline workflow, at any depth, that has no steps yet. A
   * working file may hold one (a draft the author has only named so far); the
   * parent cannot launch until a step is added.
   */
  private static emptyInlineWorkflowWarnings(
    items: readonly WorkflowStep[],
    finalStep: WorkflowStep | null | undefined
  ): WorkflowValidationWarning[] {
    const warnings: WorkflowValidationWarning[] = [];
    const visit = (step: unknown, label: string, pointer: string): void => {
      const candidate = step as WorkflowStep | null | undefined;
      if (!candidate || !isObject(candidate) || !isSubWorkflowStep(candidate)) {
        return;
      }
      const definition = candidate.workflow;
      if (typeof definition === "string" || !isObject(definition)) return;
      const authored =
        definition as unknown as AuthoredInlineWorkflowDefinition;
      if (!isMultiStepInlineDefinition(authored)) return;
      const members: unknown[] = (authored.steps ?? []).flatMap((entry) =>
        isObject(entry) && Array.isArray(entry.parallel)
          ? entry.parallel
          : [entry]
      );
      if (members.length === 0 && !authored.finalStep) {
        warnings.push({
          code: WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_INLINE_WORKFLOW,
          message: `${label}: the inline workflow has no steps yet, so this workflow cannot run until one is added`,
          propertyPointer: `${pointer}/workflow`,
        });
      }
      members.forEach((member, index) =>
        visit(
          member,
          `${label} → inline Step ${index + 1}`,
          `${pointer}/workflow/steps/${index}`
        )
      );
      visit(
        authored.finalStep,
        `${label} → inline Final step`,
        `${pointer}/workflow/finalStep`
      );
    };
    items.forEach((item, index) =>
      visit(item, `Step ${index + 1}`, `/steps/${index}`)
    );
    visit(finalStep, "Final step", "/finalStep");
    return warnings;
  }

  private getStepLimitWarning(
    stepCount: number,
    workflowMaxSteps: number | undefined,
    globalMaxSteps: number | undefined
  ): WorkflowValidationWarning | undefined {
    if (workflowMaxSteps === undefined && globalMaxSteps === undefined) {
      return undefined;
    }
    const effectiveMaxSteps = resolveEffectiveMaxSteps(
      workflowMaxSteps,
      globalMaxSteps ?? workflowMaxSteps!
    );
    if (!exceedsLimit(stepCount, effectiveMaxSteps)) return undefined;
    return {
      code: WORKFLOW_VALIDATION_WARNING_CODES.STEP_LIMIT_EXCEEDED,
      message: buildQueueSizeLimitStopReason(
        stepCount,
        effectiveMaxSteps,
        getEffectiveMaxStepsSource(workflowMaxSteps)
      ).message,
      propertyPointer: workflowMaxSteps === undefined ? "/steps" : "/maxSteps",
    };
  }
}

const INLINE_DEFINITION_ARM_REFS = {
  QUEUE: ["#/$defs/authoredMultiStep"],
  PROMPT: ["#/$defs/authoredPromptStep"],
  SCRIPT: ["#/$defs/authoredScriptStep", "#/$defs/legacyInlineScript"],
  WORKFLOW: ["#/$defs/authoredWorkflowStep"],
} as const;

/**
 * The inline-definition arms (named by the `$ref` each arm composes) that the
 * authored keys select, or `undefined` while the object has not decided a shape.
 */
function inlineDefinitionArmRefs(
  definition: Record<string, unknown>
): readonly string[] | undefined {
  if (
    hasOwn(definition, PROMPT_PROPERTIES.STEPS) ||
    hasOwn(definition, PROMPT_PROPERTIES.FINAL_STEP)
  ) {
    return INLINE_DEFINITION_ARM_REFS.QUEUE;
  }
  const stepType = definition[PROMPT_PROPERTIES.STEP_TYPE];
  if (stepType === STEP_TYPES.WORKFLOW) {
    return INLINE_DEFINITION_ARM_REFS.WORKFLOW;
  }
  if (
    stepType === STEP_TYPES.SCRIPT ||
    (stepType === undefined &&
      hasOwn(definition, PROMPT_PROPERTIES.SCRIPT) &&
      !hasOwn(definition, PROMPT_PROPERTIES.PROMPT))
  ) {
    return INLINE_DEFINITION_ARM_REFS.SCRIPT;
  }
  if (
    stepType === STEP_TYPES.PROMPT ||
    hasOwn(definition, PROMPT_PROPERTIES.PROMPT)
  ) {
    return INLINE_DEFINITION_ARM_REFS.PROMPT;
  }
  return undefined;
}

/** Index of a step kind in the schema's prompt/script single-step union. */
function stepSchemaIndex(step: Record<string, unknown>): number {
  const stepType = getStepType(step);
  switch (stepType) {
    case STEP_TYPES.PROMPT:
      return 0;
    case STEP_TYPES.SCRIPT:
      return 1;
    case STEP_TYPES.WORKFLOW:
      return 2;
    default:
      return assertNever(stepType);
  }
}
