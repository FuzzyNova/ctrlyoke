import * as fs from "fs/promises";
import * as path from "path";
import {
  getWorkflowSchemaNode,
  loadCompiledWorkflowSchema,
} from "../utils/WorkflowSchemaValidation";
import {
  INLINE_BOUNDARY_KINDS,
  visitInlineDefinitionBoundaries,
} from "../utils/InlineWorkflowDefinitionWalker";
import type { ErrorObject, ValidateFunction } from "ajv";
import {
  ExecutionProperties,
  ParallelGroupDefinition,
  PromptFile,
  ParsedPromptFile,
  PromptStep,
  InlineSubWorkflowDefinition,
  isMultiStepInlineDefinition,
  describeInvalidInlineSubWorkflowDefinition,
  isParentRunPriorContext,
  isParentRunSessionId,
  WorkflowStep,
  ScriptStep,
  SubWorkflowStep,
  StepDisplayProperties,
  EXECUTION_PROPERTY_KEYS,
  isScriptStep,
  isPromptStep,
  isSubWorkflowStep,
  getStepType,
  assertNever,
  hasExecutableSteps,
  type ScriptProperties,
  type WorkflowValidationResult,
  type WorkflowValidationWarning,
} from "../types/CtrlYokeTypes";
import { PATH_CONSTANTS } from "../utils/ConfigurationUtils";
import { toError } from "../utils/ErrorUtils";
import { isRecord as isObject } from "../utils/JsonTypeGuards";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import { stripLegacyWorkingFileLineageMetadata } from "../utils/WorkingFileMetadata";
import { Log } from "../utils/Log";
import { stripLeadingBom, truncateText } from "../utils/TextUtils";
import {
  getPromptMarkdownText,
  splitMarkdownFrontmatter,
} from "../utils/MarkdownFrontmatter";
import { getVariableKeyErrors } from "../utils/KeyValueKeyKinds";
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
  WORKFLOW_PROPERTY_KEYS,
  WORKFLOW_VALIDATION_WARNING_CODES,
  type WorkflowDocumentIssueSeverity,
  USER_FEEDBACK_ACTIONS,
  USER_FEEDBACK_SEVERITY,
  WORKTREE_MODES,
  SCRIPT_STEP_COPY_FIELDS,
  SUB_WORKFLOW_STEP_COPY_FIELDS,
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
  flattenParallelItems,
  getParallelSiblingReferenceErrors,
  normalizeParallelGroupTopology,
  type ResolvedParallelItem,
} from "./ParallelGroupTopology";
import {
  CURRENT_SCHEMA_VERSIONS,
  assertWritableSchema,
  isNewerSchemaError,
  PERSISTED_STORES,
  type NewerSchemaError,
} from "../utils/PersistedSchemaGuard";
import { migrateToCurrent } from "../utils/FormatMigrations";
import { loadYamlDocument, WORKFLOW_YAML_SCHEMA } from "./WorkflowYamlSchema";
import { getErrorMessage } from "../utils/ErrorUtils";
import {
  getPromptReferenceTexts,
  parseInlinePriorContextRefs,
} from "../utils/FileReferenceParser";

type ParallelValidationProperties = Pick<
  PromptFile,
  "priorContext" | "sessionId" | "maxSteps"
>;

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

/** References that would address the parent run cannot be used by a child run. */
export function inlineRunBoundaryErrors(
  step: SubWorkflowStep,
  label: string
): string[] {
  const inline = step.workflow;
  if (typeof inline === "string") return [];
  const invalid = describeInvalidInlineSubWorkflowDefinition(inline);
  if (invalid) return [`${label}: ${invalid}`];
  if (isMultiStepInlineDefinition(inline)) return [];
  const errors: string[] = [];
  const boundary = `${label}: Inline sub-workflow starts a new run boundary`;
  if ("sessionId" in inline && isParentRunSessionId(inline.sessionId)) {
    errors.push(
      `${boundary}; numeric and final-pass sessionId references select parent-run sessions`
    );
  }
  if ("_runtime" in inline) {
    errors.push(
      `${boundary}; inline definitions cannot author child runtime metadata`
    );
  }
  const priorContext =
    "priorContext" in inline ? inline.priorContext : undefined;
  if (isParentRunPriorContext(priorContext)) {
    errors.push(
      `${boundary}; numeric or relative priorContext selectors cannot cross into the child run`
    );
  }
  // A script step has no prompt text, so only a prompt step can carry one.
  const hasRunLocalReferences =
    isPromptStep(inline) &&
    getPromptReferenceTexts(inline).some(
      (text) => parseInlinePriorContextRefs(text).length > 0
    );
  if (hasRunLocalReferences) {
    errors.push(
      `${boundary}; inline prior-context references cannot select parent-run output`
    );
  }
  return errors;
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
 */
export function inlineForbiddenKeyIssues(
  step: SubWorkflowStep,
  stepPointer = "",
  outerTemplate = false
): InlineForbiddenKeyIssue[] {
  const issues: InlineForbiddenKeyIssue[] = [];
  if (typeof step.workflow === "string") return issues;
  const rootKeys = getForbiddenInlineRootKeys();
  visitInlineDefinitionBoundaries(
    step.workflow,
    `${stepPointer}/${PROMPT_PROPERTIES.WORKFLOW_REF}`,
    ({ node, kind, pointer }) => {
      const harness = node[PROMPT_PROPERTIES.HARNESS];
      const pattern = getWorkflowSchemaNode(
        "/$defs/templatePlaceholder/pattern"
      );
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
          : [PROMPT_PROPERTIES.RUNTIME];
      for (const key of keys) {
        if (!hasOwn(node, key)) continue;
        const prefix =
          key === PROMPT_PROPERTIES.RUNTIME
            ? INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.RUNTIME
            : INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.FILE_LEVEL;
        issues.push({
          pointer: `${pointer}/${key}`,
          message: `${prefix}: '${key}'`,
        });
      }
    }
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
  async parsePromptFile(filePath: string): Promise<ParsedPromptFile | null> {
    this.lastNewerSchemaError = undefined;
    this.lastParseError = undefined;
    try {
      const ext = path.extname(filePath).toLowerCase();

      // Handle markdown prompt files differently
      if (ext === ".md") {
        return this.parseMarkdownPromptFile(filePath);
      }

      const content = await this.readWorkflowFileContent(filePath);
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
        await this.validateAndNormalizeWithWarnings(parsed, filePath);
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
    contentPath: string
  ): Promise<{ workflow: PromptFile; warnings: WorkflowValidationWarning[] }> {
    const validation = this.validateWorkflowBeforeNormalization(
      parsed,
      contentPath,
      path.extname(contentPath).toLowerCase() === ".json" ? "JSON" : "YAML"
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
    markdownFrontmatter = false
  ): {
    parsed: unknown;
    issues: WorkflowTextValidationIssue[];
    warnings: WorkflowValidationWarning[];
  } {
    this.assertSupportedWorkflowSchema(source, contentPath, format);
    let parsed = migrateToCurrent(
      PERSISTED_STORES.WORKFLOW_DEFINITION,
      source
    ).doc;
    if (!markdownFrontmatter && isObject(parsed) && parsed._runtime) {
      parsed = migrateToCurrent(PERSISTED_STORES.RUN_FILE, parsed).doc;
    }
    if (markdownFrontmatter) return { parsed, issues: [], warnings: [] };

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

    const validation = this.validateSchema(parsed);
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
        pointer: string;
        label: string;
      }> = [];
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
          for (const { member, stepPointer } of members) {
            stepNumber += 1;
            if (isObject(member) && member.type === STEP_TYPES.WORKFLOW) {
              inlineCandidates.push({
                step: member,
                stepPointer,
                pointer: `${stepPointer}/workflow`,
                label: `Step ${stepNumber}`,
              });
            }
          }
        });
      }
      if (
        isObject(parsed.finalStep) &&
        parsed.finalStep.type === STEP_TYPES.WORKFLOW
      ) {
        inlineCandidates.push({
          step: parsed.finalStep,
          stepPointer: "/finalStep",
          pointer: "/finalStep/workflow",
          label: "Final step",
        });
      }
      if (parsed.type === STEP_TYPES.WORKFLOW) {
        inlineCandidates.push({
          step: parsed,
          stepPointer: "",
          pointer: "/workflow",
          label: "Root workflow step",
        });
      }
      // A malformed inline definition fails every arm of the schema's oneOf,
      // so its own message goes ahead of that noise.
      const shapeIssues: WorkflowTextValidationIssue[] = [];
      for (const candidate of inlineCandidates) {
        const step = candidate.step as unknown as SubWorkflowStep;
        const shapeInvalid =
          typeof step.workflow !== "string" &&
          describeInvalidInlineSubWorkflowDefinition(step.workflow) !==
            undefined;
        for (const message of inlineRunBoundaryErrors(step, candidate.label)) {
          (shapeInvalid ? shapeIssues : issues).push({
            instancePath: candidate.pointer,
            message,
            severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
          });
        }
        // Closure only warns about unknown keys, so these are errors of their own.
        for (const { pointer, message } of inlineForbiddenKeyIssues(
          step,
          candidate.stepPointer,
          hasOwn(parsed, "_templateMeta")
        )) {
          shapeIssues.push({
            instancePath: pointer,
            message: `${candidate.label}: ${message}`,
            severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
          });
        }
      }
      issues.unshift(...shapeIssues);
    }
    const uniqueIssues = new Map<string, WorkflowTextValidationIssue>();
    for (const issue of issues) {
      uniqueIssues.set(`${issue.instancePath}\0${issue.message}`, issue);
    }
    return {
      parsed,
      issues: [...uniqueIssues.values()],
      warnings: validation.warnings,
    };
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

  /**
   * Parse a .prompt.md file as a single prompt
   * @param filePath Path to the .prompt.md file
   * @returns PromptFile with single prompt item
   */
  async parseMarkdownPromptFile(
    filePath: string
  ): Promise<ParsedPromptFile | null> {
    try {
      const content = await this.readWorkflowFileContent(filePath);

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
   * Build a ScriptStep from a parsed source object
   * @param source The source object (parsed JSON/YAML)
   * @returns ScriptStep with only defined properties
   */
  private buildScriptStep(source: any): ScriptStep {
    const step: ScriptStep = { type: STEP_TYPES.SCRIPT, script: source.script };
    this.copyStepDisplayProperties(source, step);
    for (const field of SCRIPT_STEP_COPY_FIELDS) {
      if (source[field] !== undefined) {
        Object.assign(step, { [field]: source[field] });
      }
    }
    return step;
  }

  /**
   * Build a PromptStep with only explicitly set properties
   * @param promptText The authored prompt text, retained verbatim
   * @param source The source object (parsed JSON/YAML)
   * @returns PromptStep with only defined properties
   */
  private buildPromptStep(promptText: string, source: any): PromptStep {
    const promptStep: PromptStep = { prompt: promptText };

    // Only include properties that are explicitly set
    if (source.type !== undefined) promptStep.type = source.type;
    this.copyStepDisplayProperties(source, promptStep);
    this.copyExecutionProperties(source, promptStep);

    return promptStep;
  }

  private copyStepDisplayProperties(
    source: Record<string, unknown>,
    step: StepDisplayProperties
  ): void {
    if (source.name !== undefined) step.name = source.name as string;
    if (source.enabled !== undefined) step.enabled = source.enabled as boolean;
    if (source.color !== undefined) step.color = source.color as string;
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
          steps: [this.buildScriptStep(parsed)],
        };
        this.copyWorkflowLevelProperties(parsed, promptFile);
        return promptFile;
      }
      case STEP_TYPES.PROMPT:
        break;
      case STEP_TYPES.WORKFLOW: {
        const step = await this.buildSubWorkflowStep(parsed, promptFilePath);
        const promptFile: PromptFile = { steps: [step] };
        this.copyWorkflowLevelProperties(parsed, promptFile);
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
        steps: [this.buildPromptStep(promptValue, parsed)],
      };

      // Copy workflow-level properties (if present)
      this.copyWorkflowLevelProperties(parsed, promptFile);

      return promptFile;
    }

    // Handle multiple prompts format
    if (parsed.steps && Array.isArray(parsed.steps)) {
      const resolvedItems: ResolvedParallelItem[] = [];
      let resolvedStepCount = 0;
      let hasAuthoredParallelGroups = false;

      for (const item of parsed.steps) {
        if (isObject(item) && hasOwn(item, "parallel")) {
          const failFast = item.failFast;
          if (failFast !== undefined && typeof failFast !== "boolean") {
            throw new Error(
              `Step ${resolvedStepCount + 1}: parallel failFast must be a boolean`
            );
          }
          const resolvedMembers: WorkflowStep[] = await Promise.all(
            (item.parallel as any[]).map((member) =>
              this.buildNormalizedStep(member, promptFilePath)
            )
          );
          resolvedItems.push({
            parallel: resolvedMembers,
            failFast,
          });
          resolvedStepCount += resolvedMembers.length;
          hasAuthoredParallelGroups = true;
          continue;
        }

        resolvedItems.push(
          await this.buildNormalizedStep(item, promptFilePath)
        );
        resolvedStepCount += 1;
      }

      const hasParallelGroups =
        hasAuthoredParallelGroups || parsed.parallelGroups !== undefined;
      // Flatten first so both branches agree on step order. Root
      // `parallelGroups` and authored `parallel:` items are mutually exclusive
      // (`validateAuthoredParallelStructure` rejects a file carrying both), so
      // in the root branch flattening is the identity over a flat array.
      const flattened = flattenParallelItems(resolvedItems);
      const normalizedTopology =
        parsed.parallelGroups !== undefined
          ? normalizeParallelGroupTopology({
              steps: flattened.topology.steps,
              parallelGroups: parsed.parallelGroups,
            })
          : flattened.topology;
      const resolvedPrompts = normalizedTopology.steps;
      if (hasParallelGroups) {
        this.throwOnParallelReferenceErrors(
          resolvedPrompts,
          normalizedTopology.parallelGroups,
          parsed
        );
      }

      // Build PromptFile with workflow-level properties and prompts array.
      // Only this multi-step form has a workflow `name`; in the single-step
      // forms above a root `name` belongs to the step.
      const promptFile: PromptFile = {
        steps: resolvedPrompts,
      };
      const workflowName =
        typeof parsed.name === "string" ? parsed.name.trim() : "";
      if (workflowName) {
        promptFile.name = workflowName;
      }
      if (hasParallelGroups) {
        promptFile.parallelGroups = normalizedTopology.parallelGroups;
      }

      const rawFinalStep = parsed.finalStep;
      if (rawFinalStep) {
        promptFile.finalStep = await this.buildNormalizedStep(
          rawFinalStep,
          promptFilePath
        );
      }

      // Copy workflow-level properties (if present)
      this.copyWorkflowLevelProperties(parsed, promptFile);

      return promptFile;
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
        return this.buildScriptStep(source);
      case STEP_TYPES.WORKFLOW:
        return this.buildSubWorkflowStep(source, promptFilePath);
      case STEP_TYPES.PROMPT: {
        const promptValue = await this.validatePromptReference(
          source.prompt,
          promptFilePath
        );
        return this.buildPromptStep(promptValue, source);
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
      const step = {
        type: STEP_TYPES.WORKFLOW,
        workflow: source.workflow,
      } as Extract<WorkflowStep, { type: typeof STEP_TYPES.WORKFLOW }>;
      for (const key of SUB_WORKFLOW_STEP_COPY_FIELDS) {
        const value = source[key];
        if (value !== undefined) Object.assign(step, { [key]: value });
      }
      if (source._runtime !== undefined)
        step._runtime = source._runtime as typeof step._runtime;
      return step;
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
    const step = {
      type: STEP_TYPES.WORKFLOW,
      workflow: source.workflow,
    } as Extract<WorkflowStep, { type: typeof STEP_TYPES.WORKFLOW }>;
    for (const key of SUB_WORKFLOW_STEP_COPY_FIELDS) {
      const value = source[key];
      if (value !== undefined) Object.assign(step, { [key]: value });
    }
    if (source._runtime !== undefined)
      step._runtime = source._runtime as typeof step._runtime;
    return step;
  }

  private getParallelReferenceErrors(
    items: WorkflowStep[],
    parallelGroups: ParallelGroupDefinition[],
    workflowProperties?: ParallelValidationProperties
  ): string[] {
    return getParallelSiblingReferenceErrors(
      items,
      parallelGroups,
      workflowProperties
    );
  }

  private throwOnParallelReferenceErrors(
    items: WorkflowStep[],
    parallelGroups: ParallelGroupDefinition[],
    workflowProperties?: ParallelValidationProperties
  ): void {
    const errors = this.getParallelReferenceErrors(
      items,
      parallelGroups,
      workflowProperties
    );
    if (errors.length > 0) {
      throw new Error(errors.join("; "));
    }
  }

  /**
   * Copy workflow-level properties from parsed source to PromptFile.
   * Centralizes the property copying to avoid duplication between
   * single-prompt and multi-prompt normalization paths.
   */
  private copyWorkflowLevelProperties(
    parsed: any,
    promptFile: PromptFile
  ): void {
    for (const key of WORKFLOW_PROPERTY_KEYS) {
      const value = parsed[key];
      if (value !== undefined) {
        Object.assign(promptFile, {
          [key]:
            key === PROMPT_PROPERTIES.WORKTREE && value === true
              ? { mode: WORKTREE_MODES.MANAGED }
              : value,
        });
      }
    }
    if (parsed.vars !== undefined) promptFile.vars = parsed.vars;
    if (parsed.conditions !== undefined)
      promptFile.conditions = parsed.conditions;
    if (parsed.worktreePresets !== undefined)
      promptFile.worktreePresets = parsed.worktreePresets;
  }

  /** Copy every schema-backed execution property while preserving null values. */
  private copyExecutionProperties(
    source: Record<string, unknown>,
    target: ExecutionProperties
  ): void {
    for (const key of EXECUTION_PROPERTY_KEYS) {
      const value = source[key];
      if (value !== undefined) {
        Object.assign(target, { [key]: value });
      }
    }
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
      return [{ config: step, pointer: stepPointer }];
    }
    if (!isPromptStep(step)) return [];

    const sites: { config: ScriptProperties; pointer: string }[] = [];
    if (step.endCondition) {
      sites.push({
        config: step.endCondition,
        pointer: `${stepPointer}/endCondition`,
      });
    }
    if (step.preCondition) {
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
   * Validate workflow steps for execution.
   *
   * `finalStep` participates in the emptiness check only: a final-step-only
   * workflow has no queued steps by design (its final step appends them at
   * runtime), so passing it keeps that shape valid. It is still scanned for
   * warnings, which describe what will happen rather than whether it can run.
   */
  validateWorkflowSteps(
    items: WorkflowStep[],
    options?: {
      finalStep?: WorkflowStep | null;
      parallelGroups?: ParallelGroupDefinition[];
      workflowProperties?: ParallelValidationProperties;
      globalMaxSteps?: number;
      outerTemplate?: boolean;
    }
  ): WorkflowValidationResult {
    const errors: string[] = [];
    const warnings: WorkflowValidationWarning[] = [];

    if (!hasExecutableSteps({ steps: items, finalStep: options?.finalStep })) {
      errors.push("No steps found");
    }

    const stepLimitWarning = this.getStepLimitWarning(
      items.length,
      options?.workflowProperties?.maxSteps,
      options?.globalMaxSteps
    );
    if (stepLimitWarning) warnings.push(stepLimitWarning);

    if (options?.parallelGroups !== undefined) {
      try {
        normalizeParallelGroupTopology({
          steps: items,
          parallelGroups: options.parallelGroups,
        });
      } catch (error) {
        errors.push(getErrorMessage(error));
      }
      errors.push(
        ...this.getParallelReferenceErrors(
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

      if (isSubWorkflowStep(item) && typeof item.workflow !== "string") {
        errors.push(
          ...inlineRunBoundaryErrors(item, `Step ${index + 1}`),
          ...inlineForbiddenKeyErrors(
            item,
            `Step ${index + 1}`,
            options?.outerTemplate
          )
        );
        return;
      }

      // Script steps only require a non-empty script field
      if (isScriptStep(item)) {
        if (!item.script || item.script.trim().length === 0) {
          errors.push(`Step ${index + 1}: Empty script command`);
        }
        return;
      }

      if (!isPromptStep(item)) return;

      if (!item.prompt || item.prompt.trim().length === 0) {
        errors.push(`Prompt ${index + 1}: Empty prompt text`);
      }

      if (item.endCondition) {
        if (!item.endCondition.script) {
          errors.push(`Prompt ${index + 1}: End condition missing script path`);
        }
        // `expected` is optional — omitting it means "pass when the script
        // exits 0". A leftover `returns` is named explicitly so the rename is
        // obvious rather than silently dropping the author's comparison.
        if ("returns" in item.endCondition) {
          errors.push(
            `Prompt ${index + 1}: End condition \`returns\` was renamed to \`expected\`; omit it entirely to pass on exit code 0`
          );
        }
      }
    });

    if (options?.finalStep) {
      warnings.push(
        ...PromptFileParser.scriptComparisonWarnings(
          options.finalStep,
          "/finalStep",
          "Final step"
        )
      );
      if (
        isSubWorkflowStep(options.finalStep) &&
        typeof options.finalStep.workflow !== "string"
      ) {
        errors.push(
          ...inlineRunBoundaryErrors(options.finalStep, "Final step"),
          ...inlineForbiddenKeyErrors(
            options.finalStep,
            "Final step",
            options.outerTemplate
          )
        );
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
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
