import * as path from "path";
import * as fs from "fs";
import * as jsYaml from "js-yaml";
import { isDeepStrictEqual } from "util";
import { PATH_CONSTANTS } from "../utils/ConfigurationUtils";
import { Log } from "../utils/Log";
import { getErrorMessage } from "../utils/ErrorUtils";
import type { PlatformAdapter } from "../platform/PlatformAdapter";
import { getCtrlYokeUserTemplateDir } from "../utils/HarnessDirectoryUtils";
import {
  RETRY_PROMPT_PLACEHOLDERS,
  DISCOVERY_SOURCES,
  TEMPLATE_VARIABLE_TYPES,
  TEMPLATE_VARIABLE_DEFAULT_SOURCES,
  WORKFLOW_FILE_FORMATS,
  TEMPLATE_SCOPES,
  TEMPLATE_IDS,
  MAX_INSTALLED_TEMPLATE_BYTES,
  buildCustomTemplateId,
  type TemplateVariableType,
  type DiscoverySource,
  type WorkflowFileFormat,
  type SettingWriteScope,
  type TemplateVariableDefaultSource,
} from "../types/DashboardConstants";
import {
  classifyTemplateVariableDefaults,
  resolveTemplateVariableDefaults,
  type TemplateVariableDefaultsByScope,
} from "../utils/TemplateVariableDefaults";
import { PromptFileParser } from "./PromptFileParser";
import type { PromptFile } from "../types/CtrlYokeTypes";
import { loadYamlDocument, WORKFLOW_YAML_SCHEMA } from "./WorkflowYamlSchema";
import { effectiveTemplateWorktreePresets } from "../types/BuiltInWorktreePresets";
import { effectiveTemplateStepPresets } from "../types/BuiltInStepPresets";
import { effectiveTemplateConditions } from "../types/BuiltInConditionPresets";
import { quoteReferencePath } from "../utils/ContextReferenceBuilder";
import { mapTemplateScalars } from "../utils/TemplatePresetParams";

/** Scope for a custom (non-built-in) template: where it's stored and read from. */
export type TemplateScope =
  (typeof TEMPLATE_SCOPES)[keyof typeof TEMPLATE_SCOPES];

const TEMPLATE_STARTER_ID = "template-starter";
const TEMPLATE_VARIABLE_PATTERN =
  /(?<!\{)\{(?:(file|text):)?([a-z][a-zA-Z0-9]*)\}(?!\})/g;
const CUSTOM_TEMPLATE_EXTENSIONS = [
  ".ctrlyoke.yaml",
  ".ctrlyoke.yml",
  ".ctrlyoke.json",
] as const;

/**
 * A single template variable — name plus optional UI metadata.
 *
 * Type is inferred from the placeholder syntax in template content:
 *   {file:varName}  → type = 'file'  (Browse button, workspace-relative file picker)
 *   {text:varName}  → type = 'text'  (plain input, explicit)
 *   {varName}       → type = 'text'  (plain input, default)
 *
 * Templates enrich their `{placeholder}` variables via a top-level `_templateMeta` key:
 *
 *   _templateMeta:
 *     variables:
 *       specFile:                    # matches {specFile} / {file:specFile} in the body
 *         type: file                 # 'file'/'directory' (Browse), 'select' (dropdown), 'harness' (dropdown), 'text' (default)
 *         fileFilter: ["**\/*.md"]   # file-picker globs (type: file only)
 *         autoFillFilename: true     # seed the workflow name from the picked file/folder
 *       outputDir:
 *         type: directory            # Browse button that picks a folder
 *       logLevel:
 *         type: select               # dropdown; options required
 *         options: [debug, info, warn, error]
 *         default: info
 *       harness:
 *         type: harness              # renders the real harness picker (same control as workflow properties);
 *         default: claude-cli        # no `options` needed — the choices are the fixed HarnessId set
 *       testCommand:
 *         type: text
 *         default: npm test          # pre-filled in the UI; substituted if unchanged/blank
 *         description: The command that runs your test suite.  # helper text under the input
 *         multiline: true            # render a textarea instead of a single-line input
 *         required: true             # the user must provide a non-blank value
 *         allowEmpty: true           # a deliberately blank value is preserved
 *
 * If multiple variables declare autoFillFilename: true, only the first wins.
 */
export interface TemplateVariable {
  /** Matches the {placeholder} in the template content */
  name: string;
  /** 'file'/'directory' show a Browse button; 'select'/'harness'/'model' show a dropdown; 'text' (default) is a plain input */
  type?: TemplateVariableType;
  /**
   * For a 'model' variable: the name of the 'harness' variable whose models it
   * offers. Dropped during merging when it doesn't name a harness variable, so
   * the UI can trust it.
   */
  harness?: string;
  /** Glob patterns for the file picker filter. Only used when type = 'file' */
  fileFilter?: string[];
  /** Choices for the dropdown. Required (non-empty) when type = 'select' */
  options?: string[];
  /** When true, the workflow filename auto-fills with the selected file/folder basename (no extension) */
  autoFillFilename?: boolean;
  /** Helper text shown under the input in the template-instantiation UI */
  description?: string;
  /** Default value pre-filled in the UI and used when unchanged/blank, unless allowEmpty is true */
  default?: string;
  /** Value authored in `_templateMeta`, before a saved settings overlay. */
  authoredDefault?: string;
  /** Scope from which the effective default resolves. */
  defaultSource?: TemplateVariableDefaultSource;
  /** When true, the input renders as a multi-line textarea instead of a single-line field */
  multiline?: boolean;
  /** When true, workflow creation requires a non-blank value for this variable */
  required?: boolean;
  /** When true, an explicitly blank value is substituted as an empty string. */
  allowEmpty?: boolean;
}

/**
 * Template information structure for UI display
 */
export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  path: string | null;
  variables: TemplateVariable[];
  isBuiltIn: boolean;
  /** Where a custom template was discovered; undefined for built-ins. */
  source?: Exclude<
    DiscoverySource,
    typeof DISCOVERY_SOURCES.WORKSPACE_CTRLYOKE
  >;
  /** `_templateMeta.author`: free text crediting who wrote a shared template. */
  author?: string;
  /** `_templateMeta.tags`: gallery keywords. */
  tags?: string[];
  communityInstallFile?: string;
}

/** Parsed shape of a `_templateMeta` block in a template file */
interface ParsedTemplateMeta {
  name?: string;
  description?: string;
  author?: string;
  tags?: string[];
  communityInstallFile?: string;
  variables: Record<string, Partial<Omit<TemplateVariable, "name">>>;
}

/**
 * Manages workflow templates for ctrlyoke
 * - Loads built-in and custom templates
 * - Extracts variables from template content
 * - Creates workflow files from templates
 */
export class TemplateManager {
  private readonly extensionPath: string;
  private readonly promptFileParser: PromptFileParser;
  private readonly getVariableDefaults?: (
    scope: SettingWriteScope
  ) => TemplateVariableDefaultsByScope | undefined;

  // Ordered list of built-in template IDs. "blank" is special-cased (generated, no file).
  // All others are self-describing via _templateMeta in their YAML files.
  private readonly BUILT_IN_TEMPLATE_IDS = [
    TEMPLATE_IDS.BLANK,
    TEMPLATE_STARTER_ID,
    "simple-feature",
    "parallel-research",
    "fix-tests",
    "full-feature",
    "spec-driven-loop",
    "large-spec-loop",
    "feature-driven-loop",
    "bug-hunt-loop",
    "bug-drain-loop",
  ] as const;

  constructor(
    extensionPath: string,
    private readonly workspaceRootResolver: () => string | undefined,
    platform: PlatformAdapter,
    getVariableDefaults?: (
      scope: SettingWriteScope
    ) => TemplateVariableDefaultsByScope | undefined
  ) {
    this.extensionPath = extensionPath;
    this.promptFileParser = new PromptFileParser(platform);
    this.getVariableDefaults = getVariableDefaults;
  }

  /** Merge authored metadata and apply the saved overlay for the full template id. */
  private mergeTemplateVariables(
    extracted: TemplateVariable[],
    meta: Record<string, Partial<Omit<TemplateVariable, "name">>>,
    templateId: string
  ): TemplateVariable[] {
    const merged = this.mergeVariablesWithMeta(extracted, meta, templateId);
    const workspaceValues = this.getWorkspaceRoot()
      ? this.getVariableDefaults?.(TEMPLATE_SCOPES.WORKSPACE)?.[templateId]
      : undefined;
    const userValues = this.getVariableDefaults?.(TEMPLATE_SCOPES.USER)?.[
      templateId
    ];
    const { issues } = classifyTemplateVariableDefaults(
      merged,
      userValues,
      workspaceValues
    );
    const resolved = resolveTemplateVariableDefaults(
      merged,
      userValues,
      workspaceValues
    );
    for (const issue of issues) {
      Log.debug(
        `[TemplateManager] Ignoring ${issue.reason} override for template "${templateId}" variable "${issue.variableName}" at ${issue.scope} scope.`
      );
    }
    return resolved.map(({ variable }) => variable);
  }

  /**
   * Parse the `_templateMeta` block from raw template content.
   * Returns name, description, and a variable enrichment map.
   * Returns safe defaults if the block is absent or malformed.
   */
  private parseTemplateMeta(content: string): ParsedTemplateMeta {
    try {
      const parsed = loadYamlDocument(content, {
        schema: WORKFLOW_YAML_SCHEMA,
      }) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== "object") return { variables: {} };
      const meta = parsed["_templateMeta"] as
        Record<string, unknown> | undefined;
      if (!meta || typeof meta !== "object") return { variables: {} };

      const result: ParsedTemplateMeta = { variables: {} };

      if (typeof meta["name"] === "string") result.name = meta["name"];
      if (typeof meta["description"] === "string")
        result.description = meta["description"];
      if (typeof meta["author"] === "string") result.author = meta["author"];
      if (typeof meta["communityInstallFile"] === "string")
        result.communityInstallFile = meta["communityInstallFile"];
      if (
        Array.isArray(meta["tags"]) &&
        meta["tags"].every((tag) => typeof tag === "string")
      )
        result.tags = meta["tags"] as string[];

      const variablesMeta = meta["variables"];
      if (
        variablesMeta &&
        typeof variablesMeta === "object" &&
        !Array.isArray(variablesMeta)
      ) {
        for (const [varName, varMeta] of Object.entries(
          variablesMeta as Record<string, unknown>
        )) {
          if (typeof varMeta !== "object" || varMeta === null) continue;
          const vm = varMeta as Record<string, unknown>;
          const entry: Partial<Omit<TemplateVariable, "name">> = {};
          if (
            (Object.values(TEMPLATE_VARIABLE_TYPES) as unknown[]).includes(
              vm["type"]
            )
          )
            entry.type = vm["type"] as TemplateVariableType;
          if (typeof vm["harness"] === "string") entry.harness = vm["harness"];
          if (
            Array.isArray(vm["fileFilter"]) &&
            vm["fileFilter"].every((f) => typeof f === "string")
          ) {
            entry.fileFilter = vm["fileFilter"] as string[];
          }
          if (
            Array.isArray(vm["options"]) &&
            vm["options"].every((o) => typeof o === "string")
          ) {
            entry.options = vm["options"] as string[];
          }
          if (vm["autoFillFilename"] === true) entry.autoFillFilename = true;
          if (typeof vm["description"] === "string")
            entry.description = vm["description"];
          if (typeof vm["default"] === "string") entry.default = vm["default"];
          if (vm["multiline"] === true) entry.multiline = true;
          if (vm["required"] === true) entry.required = true;
          if (vm["allowEmpty"] === true) entry.allowEmpty = true;
          result.variables[varName] = entry;
        }
      }

      return result;
    } catch {
      return { variables: {} };
    }
  }

  /**
   * Merge auto-extracted variables with metadata from `_templateMeta`.
   * Meta enriches type, fileFilter, and autoFillFilename.
   *
   * Corner case: if multiple variables declare autoFillFilename: true,
   * only the first (in dialog order) gets it — subsequent ones are warned and ignored.
   */
  private mergeVariablesWithMeta(
    extracted: TemplateVariable[],
    meta: Record<string, Partial<Omit<TemplateVariable, "name">>>,
    templateName: string
  ): TemplateVariable[] {
    let autoFillAssigned = false;
    const harnessVariables = new Set(
      extracted
        .filter(
          (variable) =>
            meta[variable.name]?.type === TEMPLATE_VARIABLE_TYPES.HARNESS
        )
        .map((variable) => variable.name)
    );

    const byName = new Map(
      extracted.map((variable) => [variable.name, variable])
    );
    const ordered = [
      ...Object.keys(meta).flatMap((name) => {
        const variable = byName.get(name);
        return variable ? [variable] : [];
      }),
      ...extracted.filter((variable) => !Object.hasOwn(meta, variable.name)),
    ];
    return ordered.map((variable) => {
      const varMeta = meta[variable.name];
      if (!varMeta) return variable;

      if (varMeta.required && varMeta.allowEmpty) {
        throw new Error(
          `[TemplateManager] Template "${templateName}": variable "${variable.name}" cannot be both required and allowEmpty.`
        );
      }

      const merged: TemplateVariable = { ...variable };
      if (varMeta.type) merged.type = varMeta.type;
      if (varMeta.fileFilter) merged.fileFilter = varMeta.fileFilter;
      if (varMeta.options) merged.options = varMeta.options;
      if (varMeta.description) merged.description = varMeta.description;
      if (varMeta.default !== undefined) merged.default = varMeta.default;
      if (varMeta.multiline) merged.multiline = true;
      if (varMeta.required) merged.required = true;
      if (varMeta.allowEmpty) merged.allowEmpty = true;
      if (merged.type === TEMPLATE_VARIABLE_TYPES.MODEL && varMeta.harness) {
        if (harnessVariables.has(varMeta.harness)) {
          merged.harness = varMeta.harness;
        } else {
          Log.warn(
            `[TemplateManager] Template "${templateName}": model variable "${variable.name}" names "${varMeta.harness}", which is not a harness variable in this template; showing a text input instead.`
          );
        }
      }

      if (varMeta.autoFillFilename) {
        if (!autoFillAssigned) {
          merged.autoFillFilename = true;
          autoFillAssigned = true;
        } else {
          Log.warn(
            `[TemplateManager] Template "${templateName}": variable "${variable.name}" declares autoFillFilename but a prior variable already claims it; ignoring.`
          );
        }
      }

      return merged;
    });
  }

  /**
   * Async check for path existence (replaces synchronous existsSync)
   */
  private async pathExists(p: string): Promise<boolean> {
    try {
      await fs.promises.access(p);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get the workspace folder for the current workspace
   */
  private getWorkspaceRoot(): string | undefined {
    return this.workspaceRootResolver();
  }

  /**
   * Get the templates directory from the extension bundle
   */
  private getBuiltInTemplatesPath(): string {
    return path.join(this.extensionPath, "out", "templates", "workflows");
  }

  /**
   * Get the custom templates directory in the workspace
   */
  private getCustomTemplatesPath(): string | null {
    const workspaceRoot = this.getWorkspaceRoot();
    if (!workspaceRoot) return null;
    return path.join(
      workspaceRoot,
      PATH_CONSTANTS.CTRLYOKE_DIR,
      PATH_CONSTANTS.TEMPLATES_DIR
    );
  }

  /**
   * Get the user-level (machine-wide) custom templates directory (~/.ctrlyoke/templates).
   */
  private getUserTemplatesPath(): string {
    return getCtrlYokeUserTemplateDir();
  }

  /**
   * Resolve the templates directory for a given scope. Returns null for
   * "workspace" scope when no workspace folder is open.
   */
  private getTemplatesPathForScope(scope: TemplateScope): string | null {
    return scope === TEMPLATE_SCOPES.USER
      ? this.getUserTemplatesPath()
      : this.getCustomTemplatesPath();
  }

  /**
   * Parse a custom template ID of the form `custom:<scope>:<name>`.
   * Template names can't contain `:` (rejected at creation time), so
   * splitting on the first colon after the "custom:" prefix is unambiguous.
   */
  private parseCustomTemplateId(templateId: string): {
    scope: TemplateScope;
    name: string;
  } {
    const rest = templateId.substring("custom:".length);
    const separatorIndex = rest.indexOf(":");
    if (separatorIndex === -1) {
      throw new Error(`Malformed custom template ID: ${templateId}`);
    }
    const scope = rest.substring(0, separatorIndex);
    const name = rest.substring(separatorIndex + 1);
    if (scope !== TEMPLATE_SCOPES.USER && scope !== TEMPLATE_SCOPES.WORKSPACE) {
      throw new Error(`Malformed custom template ID: ${templateId}`);
    }
    return { scope, name };
  }

  /** Resolve a custom template regardless of whether it is authored as YAML or JSON. */
  private async findCustomTemplatePath(
    scope: TemplateScope,
    name: string
  ): Promise<string | undefined> {
    const customPath = this.getTemplatesPathForScope(scope);
    if (!customPath) return undefined;

    for (const extension of CUSTOM_TEMPLATE_EXTENSIONS) {
      const candidate = path.join(customPath, `${name}${extension}`);
      if (await this.pathExists(candidate)) return candidate;
    }
    return undefined;
  }

  private getCustomTemplateExtension(
    format: WorkflowFileFormat
  ): (typeof CUSTOM_TEMPLATE_EXTENSIONS)[number] {
    if (format === WORKFLOW_FILE_FORMATS.YAML) return ".ctrlyoke.yaml";
    if (format === WORKFLOW_FILE_FORMATS.JSON) return ".ctrlyoke.json";
    throw new Error(`Unsupported template format: ${String(format)}`);
  }

  /**
   * Get all available templates (built-in + custom + action).
   *
   * Built-in templates are self-describing: name, description, and variable enrichment
   * come from the `_templateMeta` block in each YAML file, same as user templates.
   */
  async getAvailableTemplates(): Promise<TemplateInfo[]> {
    const templates: TemplateInfo[] = [];

    // The blank template is generated — no file, no metadata to parse
    templates.push({
      id: TEMPLATE_IDS.BLANK,
      name: "Blank",
      description: "Empty 2-prompt workflow",
      path: null,
      variables: [],
      isBuiltIn: true,
    });

    // All other built-ins are loaded from their YAML files
    for (const id of this.BUILT_IN_TEMPLATE_IDS) {
      if (id === TEMPLATE_IDS.BLANK) continue;
      const templatePath = path.join(
        this.getBuiltInTemplatesPath(),
        `${id}.ctrlyoke.yaml`
      );
      try {
        const content = await fs.promises.readFile(templatePath, "utf-8");
        const meta = this.parseTemplateMeta(content);
        const extracted = this.extractTemplateVariables(content);
        const variables = this.mergeTemplateVariables(
          extracted,
          meta.variables,
          id
        );
        templates.push({
          id,
          name: meta.name ?? id,
          description: meta.description ?? "",
          path: templatePath,
          variables,
          isBuiltIn: true,
        });
      } catch (error) {
        Log.warn(
          `[TemplateManager] Failed to load built-in template: ${id}`,
          error
        );
      }
    }

    // Discover custom templates from .ctrlyoke/templates/
    const customTemplates = await this.discoverCustomTemplates();
    templates.push(...customTemplates);

    return templates;
  }

  /**
   * Get template content by ID
   */
  async getTemplateContent(templateId: string): Promise<string> {
    if (templateId === TEMPLATE_IDS.BLANK) {
      return this.getBlankTemplateContent();
    }

    // Check if it's a custom template (starts with "custom:")
    if (templateId.startsWith("custom:")) {
      const { scope, name } = this.parseCustomTemplateId(templateId);
      const templatePath = await this.findCustomTemplatePath(scope, name);
      if (!templatePath) {
        throw new Error(`Custom template not found: ${name}`);
      }
      return await fs.promises.readFile(templatePath, "utf-8");
    }

    // Built-in template (source is .yaml)
    const templatePath = path.join(
      this.getBuiltInTemplatesPath(),
      `${templateId}.ctrlyoke.yaml`
    );
    return await fs.promises.readFile(templatePath, "utf-8");
  }

  /**
   * Get blank template content (generated, not stored as file)
   */
  getBlankTemplateContent(): string {
    return JSON.stringify(
      {
        steps: [{ prompt: "" }, { prompt: "" }],
      },
      null,
      2
    );
  }

  /**
   * Get template info by ID
   */
  async getTemplateInfo(templateId: string): Promise<TemplateInfo | undefined> {
    const templates = await this.getAvailableTemplates();
    return templates.find((t) => t.id === templateId);
  }

  /**
   * Extract variables from template content.
   *
   * Supports typed placeholder syntax:
   *   {file:varName}  → TemplateVariable with type = 'file'
   *   {text:varName}  → TemplateVariable with type = 'text'
   *   {varName}       → TemplateVariable with no explicit type (defaults to text in UI)
   *
   * Retry prompt placeholders are filtered out.
   * Duplicate names are deduplicated; first occurrence wins.
   */
  extractVariables(content: string): TemplateVariable[] {
    const reserved = new Set<string>(Object.values(RETRY_PROMPT_PLACEHOLDERS));
    const seen = new Set<string>();
    const variables: TemplateVariable[] = [];

    let match;
    while ((match = TEMPLATE_VARIABLE_PATTERN.exec(content)) !== null) {
      const [, typePrefix, name] = match;
      if (!reserved.has(name) && !seen.has(name)) {
        seen.add(name);
        const variable: TemplateVariable = { name };
        if (
          typePrefix === TEMPLATE_VARIABLE_TYPES.FILE ||
          typePrefix === TEMPLATE_VARIABLE_TYPES.TEXT
        ) {
          variable.type = typePrefix;
        }
        variables.push(variable);
      }
    }

    return variables;
  }

  /**
   * Replace variables in template content with provided values.
   * Handles plain {varName}, {file:varName}, and {text:varName} placeholders.
   */
  replaceVariables(content: string, variables: Record<string, string>): string {
    return content.replace(
      TEMPLATE_VARIABLE_PATTERN,
      (placeholder, _typePrefix, name: string, offset: number) => {
        const value = variables[name];
        if (value === undefined) return placeholder;
        return content[offset - 1] === "@" && value !== ""
          ? quoteReferencePath(value)
          : value;
      }
    );
  }

  /**
   * The variables a template asks for. Like `extractVariables`, but a
   * placeholder that names a param of the step preset enclosing it belongs to
   * that preset (copied in when the preset is used), so it is not a template
   * variable unless it also appears somewhere it is one.
   */
  private extractTemplateVariables(content: string): TemplateVariable[] {
    const extracted = this.extractVariables(content);
    let document: unknown;
    try {
      document = loadYamlDocument(content, { schema: WORKFLOW_YAML_SCHEMA });
    } catch {
      return extracted;
    }
    const outside: string[] = [];
    let anyProtected = false;
    mapTemplateScalars(document, (text, presetParams) => {
      if (presetParams.size > 0) anyProtected = true;
      outside.push(this.protectPresetParams(text, presetParams));
      return text;
    });
    if (!anyProtected) return extracted;
    const kept = new Map(
      this.extractVariables(outside.join("\n")).map((v) => [v.name, v])
    );
    return extracted.flatMap((variable) => {
      const inScope = kept.get(variable.name);
      if (inScope) return [inScope];
      return this.isPresetParamName(document, variable.name) ? [] : [variable];
    });
  }

  /** Remove a preset's own param placeholders so they are not extracted. */
  private protectPresetParams(
    text: string,
    presetParams: ReadonlySet<string>
  ): string {
    if (presetParams.size === 0) return text;
    return text.replace(
      TEMPLATE_VARIABLE_PATTERN,
      (placeholder, _typePrefix, name: string) =>
        presetParams.has(name) ? "" : placeholder
    );
  }

  private isPresetParamName(document: unknown, name: string): boolean {
    let found = false;
    mapTemplateScalars(document, (text, presetParams) => {
      if (presetParams.has(name)) found = true;
      return text;
    });
    return found;
  }

  /**
   * Replace template placeholders only in scalar values, never in object keys,
   * and never a name the enclosing step preset declares as a param.
   */
  private substituteVariablesInValues(
    document: unknown,
    variables: Record<string, string>
  ): unknown {
    return mapTemplateScalars(document, (text, presetParams) => {
      if (presetParams.size === 0)
        return this.replaceVariables(text, variables);
      const scoped = { ...variables };
      for (const name of presetParams) delete scoped[name];
      return this.replaceVariables(text, scoped);
    });
  }

  /**
   * Instantiate a template into a PromptFile: substitute variables, strip
   * `_templateMeta`, then validate/normalize the result the same way a real
   * workflow file would be. Writes nothing to disk — callers are responsible
   * for creating a working file from the returned steps (the working file is
   * the only artifact a workflow-creation path produces; see WORKING_FILE_MODEL_PLAN).
   * @param templateId Template ID to use
   * @param variables Variable values to substitute
   * @returns Normalized PromptFile (steps + any workflow-level properties)
   */
  async createWorkflow(
    templateId: string,
    variables: Record<string, string>
  ): Promise<PromptFile> {
    const workspaceRoot = this.getWorkspaceRoot();
    if (!workspaceRoot) {
      throw new Error("No workspace folder available");
    }

    // Get template content (built-ins are YAML; custom templates may be YAML or JSON)
    const templateContent = await this.getTemplateContent(templateId);

    // Apply defaults to absent values, and to blank values unless the author
    // opted in to treating a blank as intentional.
    const declared = this.mergeTemplateVariables(
      this.extractTemplateVariables(templateContent),
      this.parseTemplateMeta(templateContent).variables,
      templateId
    );
    const withDefaults: Record<string, string> = { ...variables };
    for (const variable of declared) {
      const provided = withDefaults[variable.name];
      if (
        provided === undefined ||
        (!variable.allowEmpty && !provided.trim())
      ) {
        if (variable.default === undefined) continue;
        withDefaults[variable.name] = variable.default;
      } else if (variable.allowEmpty && !provided.trim()) {
        withDefaults[variable.name] = "";
      }
    }

    const missingRequired = declared
      .filter(
        (variable) => variable.required && !withDefaults[variable.name]?.trim()
      )
      .map((variable) => variable.name);
    if (missingRequired.length > 0) {
      throw new Error(
        `Missing required template variable(s): ${missingRequired.join(", ")}`
      );
    }

    for (const variable of declared) {
      if (withDefaults[variable.name] === undefined) {
        withDefaults[variable.name] = "";
      }
    }

    // Parse first (yaml.load handles both YAML and JSON), then replace only
    // scalar values so user input cannot change the template's YAML structure.
    // Strip _templateMeta — it's template-authoring metadata, not a workflow execution field.
    const parsed = this.substituteVariablesInValues(
      loadYamlDocument(templateContent, { schema: WORKFLOW_YAML_SCHEMA }),
      withDefaults
    ) as Record<string, unknown>;
    const conditions = effectiveTemplateConditions(parsed, true);
    if (conditions !== undefined) parsed.conditions = conditions;
    const worktreePresets = effectiveTemplateWorktreePresets(parsed, true);
    if (worktreePresets !== undefined) parsed.worktreePresets = worktreePresets;
    const stepPresets = effectiveTemplateStepPresets(parsed, true);
    if (stepPresets !== undefined) parsed.stepPresets = stepPresets;
    delete parsed["_templateMeta"];

    // Validate/normalize with the same schema and step-building logic a
    // real workflow file goes through. contentPath only needs to resolve
    // relative `@file` references to the workspace root — there is no real
    // source file for a template-created workflow.
    const contentPath = path.join(
      workspaceRoot,
      "template-workflow.ctrlyoke.json"
    );
    return this.promptFileParser.validateAndNormalize(parsed, contentPath);
  }

  /**
   * Validate a custom template name — same rules regardless of which entry
   * point (Command Palette InputBox or the webview's create-template form)
   * supplied it, since the webview path has no native validateInput hook.
   */
  private validateTemplateName(templateName: string): void {
    if (!templateName || !templateName.trim()) {
      throw new Error("Template name is required");
    }
    if (/[<>:"/\\|?*\x00-\x1f]/.test(templateName)) {
      throw new Error("Invalid characters in template name");
    }
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(templateName)) {
      throw new Error("Reserved filename");
    }
  }

  /**
   * Resolve the destination path for a new custom template, ensuring the
   * scope's templates directory exists and the name isn't already taken.
   * Shared by `createCustomTemplate` and `saveWorkflowAsTemplate`.
   */
  private async prepareCustomTemplatePath(
    templateName: string,
    scope: TemplateScope,
    format: WorkflowFileFormat
  ): Promise<string> {
    this.validateTemplateName(templateName);

    const customPath = this.getTemplatesPathForScope(scope);
    if (!customPath) {
      throw new Error("No workspace folder available");
    }

    if (!(await this.pathExists(customPath))) {
      await fs.promises.mkdir(customPath, { recursive: true });
    }

    if (await this.findCustomTemplatePath(scope, templateName)) {
      throw new Error(`Template already exists: ${templateName}`);
    }

    return path.join(
      customPath,
      `${templateName}${this.getCustomTemplateExtension(format)}`
    );
  }

  private serializeTemplate(
    template: Record<string, unknown>,
    format: WorkflowFileFormat
  ): string {
    // No `$schema` key or YAML modeline — see WorkflowLibraryHandlers's save path.
    if (format === WORKFLOW_FILE_FORMATS.YAML) {
      return jsYaml.dump(template, {
        lineWidth: -1,
        noRefs: true,
        quoteStyle: "double",
      });
    }
    return JSON.stringify(template, null, 2);
  }

  /** Add install provenance while preserving YAML comments and formatting. */
  private addCommunityInstallMarker(
    content: string,
    parsed: Record<string, unknown>,
    format: WorkflowFileFormat,
    marker: string
  ): string {
    const metadata = parsed["_templateMeta"] as Record<string, unknown>;
    metadata.communityInstallFile = marker;
    if (format === WORKFLOW_FILE_FORMATS.JSON) {
      return this.serializeTemplate(parsed, format);
    }

    const lines = content.split(/(?<=\n)/);
    const metaIndex = lines.findIndex((line) =>
      /^_templateMeta\s*:\s*(?:#.*)?(?:\r?\n)?$/.test(line)
    );
    if (metaIndex >= 0) {
      const nextTopLevel = lines.findIndex(
        (line, index) =>
          index > metaIndex && /^(?!\s)(?:[^\s#][^:]*):/.test(line)
      );
      const end = nextTopLevel < 0 ? lines.length : nextTopLevel;
      // The first key line (not a comment, whose indentation is free) sets
      // the mapping's indentation.
      const childIndex = lines.findIndex(
        (line, index) =>
          index > metaIndex && index < end && /^\s+[^\s#]/.test(line)
      );
      if (childIndex >= 0) {
        const indentation = lines[childIndex].match(/^\s+/)?.[0] ?? "  ";
        const newline = content.includes("\r\n") ? "\r\n" : "\n";
        const markerLine = `${indentation}communityInstallFile: ${JSON.stringify(marker)}${newline}`;
        // Only a key at the mapping's own indentation; a deeper line could be
        // block-scalar text or a nested mapping.
        const existingIndex = lines.findIndex(
          (line, index) =>
            index > metaIndex &&
            index < end &&
            line.startsWith(indentation) &&
            /^communityInstallFile\s*:/.test(line.slice(indentation.length))
        );
        if (existingIndex >= 0) lines[existingIndex] = markerLine;
        else {
          if (
            end === lines.length &&
            lines[end - 1] &&
            !/\r?\n$/.test(lines[end - 1])
          ) {
            lines[end - 1] += newline;
          }
          lines.splice(end, 0, markerLine);
        }
        const edited = lines.join("");
        // A line edit can't see every YAML layout; keep it only when it
        // parses back to exactly the marked document.
        try {
          const reparsed = loadYamlDocument(edited, {
            schema: WORKFLOW_YAML_SCHEMA,
          });
          if (isDeepStrictEqual(reparsed, parsed)) return edited;
        } catch {
          // Fall through to the structured fallback.
        }
      }
    }

    // Flow mappings and unusual metadata layouts need a structured fallback.
    return this.serializeTemplate(parsed, format);
  }

  /**
   * Create a custom template by cloning an existing template. Keeping the base
   * in the normal template registry means every available template — built-in
   * or custom — can be used as a starting point without an inline special case.
   *
   * @param templateName Name for the new template
   * @param scope Where to store the template: "workspace" (.ctrlyoke/templates)
   *   or "user" (~/.ctrlyoke/templates, machine-wide)
   * @param format Serialization format for the custom template
   * @param baseTemplateId Existing built-in or custom template to clone
   * @returns Path to created template file
   */
  async createCustomTemplate(
    templateName: string,
    scope: TemplateScope = TEMPLATE_SCOPES.WORKSPACE,
    format: WorkflowFileFormat = WORKFLOW_FILE_FORMATS.YAML,
    baseTemplateId: string = TEMPLATE_STARTER_ID
  ): Promise<string> {
    const fullPath = await this.prepareCustomTemplatePath(
      templateName,
      scope,
      format
    );
    const baseInfo = await this.getTemplateInfo(baseTemplateId);
    if (!baseInfo) {
      throw new Error(`Base template not found: ${baseTemplateId}`);
    }
    const baseContent = await this.getTemplateContent(baseTemplateId);
    const parsed = loadYamlDocument(baseContent, {
      schema: WORKFLOW_YAML_SCHEMA,
    });
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Template has invalid content: ${baseTemplateId}`);
    }

    const base = parsed as Record<string, unknown>;
    const existingMeta =
      base["_templateMeta"] &&
      typeof base["_templateMeta"] === "object" &&
      !Array.isArray(base["_templateMeta"])
        ? (base["_templateMeta"] as Record<string, unknown>)
        : {};
    const existingVariables =
      existingMeta["variables"] &&
      typeof existingMeta["variables"] === "object" &&
      !Array.isArray(existingMeta["variables"])
        ? (existingMeta["variables"] as Record<string, unknown>)
        : {};
    const variablesToCopy = new Set(
      baseInfo.variables
        .filter(
          (variable) =>
            variable.defaultSource !==
              TEMPLATE_VARIABLE_DEFAULT_SOURCES.TEMPLATE &&
            variable.default !== undefined
        )
        .map((variable) => variable.name)
    );

    // Linked harnesses and models are a single saved choice, so bake the whole
    // pair into the copy even when one member resolves to its authored value.
    for (const variable of baseInfo.variables) {
      if (variable.type !== TEMPLATE_VARIABLE_TYPES.HARNESS) continue;
      const linkedModels = baseInfo.variables.filter(
        (candidate) =>
          candidate.type === TEMPLATE_VARIABLE_TYPES.MODEL &&
          candidate.harness === variable.name
      );
      if (
        [variable.name, ...linkedModels.map((model) => model.name)].some(
          (name) => variablesToCopy.has(name)
        )
      ) {
        variablesToCopy.add(variable.name);
        for (const model of linkedModels) variablesToCopy.add(model.name);
      }
    }

    const copiedVariables = { ...existingVariables };
    for (const variable of baseInfo.variables) {
      if (!variablesToCopy.has(variable.name) || variable.default === undefined)
        continue;
      const existingVariable = copiedVariables[variable.name];
      copiedVariables[variable.name] = {
        ...(existingVariable &&
        typeof existingVariable === "object" &&
        !Array.isArray(existingVariable)
          ? (existingVariable as Record<string, unknown>)
          : {}),
        default: variable.default,
      };
    }

    const copiedMeta: Record<string, unknown> = {
      ...existingMeta,
      name: templateName,
    };
    delete copiedMeta.communityInstallFile;
    if (variablesToCopy.size > 0) copiedMeta.variables = copiedVariables;
    const template = {
      ...base,
      _templateMeta: copiedMeta,
    };

    await fs.promises.writeFile(
      fullPath,
      this.serializeTemplate(template, format),
      "utf-8"
    );

    return fullPath;
  }

  /**
   * Save a workflow's current values as a new custom template — a literal
   * snapshot, not a parameterized starter. The caller (WorkflowLibraryHandlers)
   * supplies the already-cleaned workflow content (runtime fields stripped,
   * same allowlist used when saving a plain workflow file); the user hand-edits
   * the result afterward to swap in {placeholder} variables, same as any
   * other custom template.
   *
   * @param templateName Name for the new template
   * @param scope Where to store the template: "workspace" (.ctrlyoke/templates)
   *   or "user" (~/.ctrlyoke/templates, machine-wide)
   * @param workflowContent Cleaned workflow object (steps/finalStep/vars/etc.)
   * @param format Serialization format for the custom template
   * @returns Path to created template file
   */
  async saveWorkflowAsTemplate(
    templateName: string,
    scope: TemplateScope,
    workflowContent: Record<string, unknown>,
    format: WorkflowFileFormat = WORKFLOW_FILE_FORMATS.YAML
  ): Promise<string> {
    const fullPath = await this.prepareCustomTemplatePath(
      templateName,
      scope,
      format
    );

    const workflowMeta =
      workflowContent["_templateMeta"] &&
      typeof workflowContent["_templateMeta"] === "object" &&
      !Array.isArray(workflowContent["_templateMeta"])
        ? { ...(workflowContent["_templateMeta"] as Record<string, unknown>) }
        : {};
    delete workflowMeta.communityInstallFile;
    const template = {
      ...workflowContent,
      _templateMeta: {
        ...workflowMeta,
        name: templateName,
        description: "",
      },
    };

    await fs.promises.writeFile(
      fullPath,
      this.serializeTemplate(template, format),
      "utf-8"
    );

    return fullPath;
  }

  /**
   * Install a template someone else wrote (a community template downloaded
   * from the network) as a new custom template. The content is untrusted, so
   * it must parse, declare `_templateMeta`, and pass the workflow schema
   * before anything is written; absent provenance changes, it is written byte
   * for byte. YAML provenance is inserted into the metadata block to preserve
   * comments and layout, with serialization only as a fallback.
   *
   * @param templateName Name for the installed template (its file basename)
   * @param scope Where to store the template
   * @param format Format the content is written in
   * @param content Raw template file content
   * @returns Path and id of the installed template
   */
  async installTemplateContent(
    templateName: string,
    scope: TemplateScope,
    format: WorkflowFileFormat,
    content: string,
    communityInstallFile?: string
  ): Promise<{ path: string; templateId: string }> {
    if (Buffer.byteLength(content, "utf-8") > MAX_INSTALLED_TEMPLATE_BYTES) {
      throw new Error(
        `Template is larger than ${MAX_INSTALLED_TEMPLATE_BYTES / 1024} KB`
      );
    }
    let parsed: unknown;
    try {
      parsed = loadYamlDocument(content, { schema: WORKFLOW_YAML_SCHEMA });
    } catch (error) {
      throw new Error(
        `Template is not valid ${format === WORKFLOW_FILE_FORMATS.JSON ? "JSON" : "YAML"}: ${getErrorMessage(error)}`
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Template is not a workflow object");
    }
    const meta = (parsed as Record<string, unknown>)["_templateMeta"];
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
      throw new Error("Template has no _templateMeta block");
    }
    // Throws on any schema error; unknown keys from a newer schema are only
    // warnings, the same leniency the template loader applies.
    this.promptFileParser.getSchemaWarnings(parsed);

    if (communityInstallFile) {
      content = this.addCommunityInstallMarker(
        content,
        parsed as Record<string, unknown>,
        format,
        communityInstallFile
      );
    }
    const fullPath = await this.prepareCustomTemplatePath(
      templateName,
      scope,
      format
    );
    // `wx` so a file created since the collision check is never overwritten.
    await fs.promises.writeFile(fullPath, content, {
      encoding: "utf-8",
      flag: "wx",
    });
    return {
      path: fullPath,
      templateId: buildCustomTemplateId(scope, templateName),
    };
  }

  /** Check for a local pre-provenance copy without needing library content. */
  async hasUnmarkedCommunityInstallCandidate(
    templateName: string,
    scope: TemplateScope,
    expectedFile: string
  ): Promise<boolean> {
    this.validateTemplateName(templateName);
    const directory = this.getTemplatesPathForScope(scope);
    if (!directory) return false;
    let content: string;
    try {
      content = await fs.promises.readFile(
        path.join(directory, expectedFile),
        "utf-8"
      );
    } catch {
      return false;
    }
    let parsed: unknown;
    try {
      // This is only a download hint, not a validity check. The exact-byte
      // migration gate below decides whether any file can actually be marked.
      parsed = jsYaml.load(content);
    } catch {
      return true;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return true;
    const metadata = (parsed as Record<string, unknown>)["_templateMeta"];
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
      return true;
    return (
      typeof (metadata as Record<string, unknown>).communityInstallFile !==
      "string"
    );
  }

  /** Mark an exact, pre-provenance community copy as an install in place. */
  async markLegacyCommunityInstall(
    templateName: string,
    scope: TemplateScope,
    format: WorkflowFileFormat,
    expectedFile: string,
    libraryContent: string
  ): Promise<boolean> {
    this.validateTemplateName(templateName);
    const directory = this.getTemplatesPathForScope(scope);
    if (!directory) return false;
    const filePath = path.join(directory, expectedFile);
    let current: Buffer;
    try {
      current = await fs.promises.readFile(filePath);
    } catch {
      return false;
    }
    if (!current.equals(Buffer.from(libraryContent, "utf-8"))) return false;

    let parsed: unknown;
    try {
      parsed = loadYamlDocument(libraryContent, {
        schema: WORKFLOW_YAML_SCHEMA,
      });
    } catch {
      return false;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return false;
    const metadata = (parsed as Record<string, unknown>)["_templateMeta"];
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
      return false;
    const meta = metadata as Record<string, unknown>;
    if (typeof meta.communityInstallFile === "string") return false;

    // Recheck immediately before writing so an edit made during the fetch is preserved.
    const latest = await fs.promises.readFile(filePath);
    if (!latest.equals(current)) return false;
    await fs.promises.writeFile(
      filePath,
      this.addCommunityInstallMarker(
        libraryContent,
        parsed as Record<string, unknown>,
        format,
        expectedFile
      ),
      "utf-8"
    );
    return true;
  }

  async uninstallCommunityTemplate(
    templateName: string,
    scope: TemplateScope
  ): Promise<string> {
    this.validateTemplateName(templateName);
    const directory = this.getTemplatesPathForScope(scope);
    if (!directory)
      throw new Error(`Template is not installed: ${templateName}`);
    for (const extension of CUSTOM_TEMPLATE_EXTENSIONS) {
      const expectedFile = `${templateName}${extension}`;
      const templatePath = path.join(directory, expectedFile);
      let content: string;
      try {
        content = await fs.promises.readFile(templatePath, "utf-8");
      } catch {
        continue;
      }
      if (
        this.parseTemplateMeta(content).communityInstallFile === expectedFile
      ) {
        await fs.promises.unlink(templatePath);
        return templatePath;
      }
    }
    throw new Error(
      `Template "${templateName}" is not recorded as a community install and was not deleted. Delete it from the template manager if you want to remove it.`
    );
  }

  /**
   * Discover custom templates from both the workspace (.ctrlyoke/templates/)
   * and user (~/.ctrlyoke/templates/) directories.
   */
  private async discoverCustomTemplates(): Promise<TemplateInfo[]> {
    const [workspaceTemplates, userTemplates] = await Promise.all([
      this.discoverTemplatesInDir(
        this.getCustomTemplatesPath(),
        DISCOVERY_SOURCES.WORKSPACE
      ),
      this.discoverTemplatesInDir(
        this.getUserTemplatesPath(),
        DISCOVERY_SOURCES.USER
      ),
    ]);

    return [...workspaceTemplates, ...userTemplates];
  }

  /**
   * Discover all YAML and JSON custom templates in a single directory.
   * @param dirPath Directory to scan (null = skip silently, e.g. no workspace open)
   * @param source Scope label attached to each discovered template
   */
  private async discoverTemplatesInDir(
    dirPath: string | null,
    source: TemplateScope
  ): Promise<TemplateInfo[]> {
    if (!dirPath || !(await this.pathExists(dirPath))) {
      return [];
    }

    const templates: TemplateInfo[] = [];

    try {
      const files = await fs.promises.readdir(dirPath);
      const seenNames = new Set<string>();
      for (const extension of CUSTOM_TEMPLATE_EXTENSIONS) {
        for (const file of files.filter((candidate) =>
          candidate.endsWith(extension)
        )) {
          const fullPath = path.join(dirPath, file);
          const name = file.slice(0, -extension.length);

          if (seenNames.has(name)) {
            Log.warn(
              `[TemplateManager] Ignoring duplicate custom template basename in ${dirPath}: ${file}`
            );
            continue;
          }
          try {
            const content = await fs.promises.readFile(fullPath, "utf-8");
            const meta = this.parseTemplateMeta(content);
            const extracted = this.extractTemplateVariables(content);
            const templateId = buildCustomTemplateId(source, name);
            const variables = this.mergeTemplateVariables(
              extracted,
              meta.variables,
              templateId
            );

            templates.push({
              id: templateId,
              name: meta.name ?? name,
              description: meta.description ?? "Custom template",
              path: fullPath,
              variables,
              isBuiltIn: false,
              source,
              ...(meta.author ? { author: meta.author } : {}),
              ...(meta.tags ? { tags: meta.tags } : {}),
              ...(meta.communityInstallFile === file
                ? { communityInstallFile: meta.communityInstallFile }
                : {}),
            });
            seenNames.add(name);
          } catch (error) {
            Log.warn(
              `[TemplateManager] Failed to read custom template: ${file}`,
              error
            );
          }
        }
      }
    } catch (error) {
      Log.warn(
        `[TemplateManager] Failed to discover custom templates in ${dirPath}:`,
        error
      );
    }

    return templates;
  }
}
