import * as fs from "fs";
import * as path from "path";
import { isDeepStrictEqual } from "util";
import { isReferenceUnresolvedInParent } from "../types/ConditionPresetResolver";
import { collapseLinkedStepsLogged } from "../types/LinkedStepWrites";
import { getDeclaredPreset } from "../utils/McpNamedPresets";
import {
  decidePresetCarry,
  PRESET_CARRY_DECISIONS,
} from "../types/PresetResolution";
import {
  isWorktreePresetReference,
  resolveWorktreePreset,
} from "../types/WorktreePresetResolver";
import {
  isMultiStepInlineDefinition,
  type AuthoredInlineWorkflowDefinition,
  type InlineExtractReport,
  type InlineExtractTrust,
  type PromptFile,
  type WorkingFile,
} from "../types/CtrlYokeTypes";
import { isRecord } from "../utils/JsonTypeGuards";
import {
  CTRLYOKE_FILE_KINDS,
  INLINE_EXTRACT_REFUSAL_CODES,
  INLINE_EXTRACT_TRUST_SCOPES,
  PROMPT_PROPERTIES,
  WORKFLOW_FILE_FORMATS,
  type InlineExtractRefusalCode,
  type WorkflowFileFormat,
} from "../types/DashboardConstants";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import { INLINE_INHERITED_EXECUTION_KEYS } from "../utils/InlineSubWorkflowMaterializer";
import { pathsEqual } from "../utils/PathCasing";
import {
  isPathWithinDirectory,
  realpathOrResolved,
  relativePathEscapes,
} from "../utils/PathSecurity";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../utils/PersistedSchemaGuard";
import { getCtrlYokeFileKind } from "../utils/WorkflowFileKind";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import { slugifyWorktreeName } from "../utils/WorktreeNameUtils";
import { PATH_CONSTANTS } from "../utils/ConfigurationUtils";
import { computeInlineInheritedLayer } from "./InlineInheritedLayer";
import {
  recordedCliVarNames,
  withoutCliVars,
  withoutSettingsDefaults,
  type SettingsDefaultsProvider,
} from "./InlineWorkflowCopy";
import { PromptFileLoader } from "./orchestration/PromptFileLoader";
import { PromptFileParser } from "./PromptFileParser";
import {
  projectInlineDefinition,
  toAuthoredInlineDefinition,
} from "./InlineProjection";
import { PromptFileResolver } from "./PromptFileResolver";
import {
  destinationPromptFileReference,
  rebaseInlineDefinitionPaths,
} from "./WorkflowStepPathRebaser";
import { serializeWorkflowDocument } from "./WorkflowYamlSchema";

/**
 * The root keys Extract writes when the inline root omits them and the
 * parent supplies them (I12): what {@link computeInlineInheritedLayer} hands
 * an inline child, minus `vars` (merged by name) and `trustedExternalRoots`
 * (carried as the file's trust scope).
 */
const BAKED_ROOT_KEYS: readonly string[] = [
  ...INLINE_INHERITED_EXECUTION_KEYS,
  PROMPT_PROPERTIES.PRIOR_CONTEXT,
  PROMPT_PROPERTIES.MAX_STEPS,
];

type ConditionKey =
  | typeof PROMPT_PROPERTIES.END_CONDITION
  | typeof PROMPT_PROPERTIES.PRE_CONDITION;

function isConditionKey(key: string): key is ConditionKey {
  return (
    key === PROMPT_PROPERTIES.END_CONDITION ||
    key === PROMPT_PROPERTIES.PRE_CONDITION
  );
}

/**
 * The value to write for an inherited `endCondition`/`preCondition`. The layer
 * hands over the condition its reference resolved to, but the file should keep
 * the reference where it can: when the writing scope (the parent) declares the
 * preset, the preset is copied into the new file's `conditions` under its name
 * and the reference is written as it was. When the file already defines a
 * different preset of that name, the reference would resolve to the wrong
 * check, so the resolved condition is written instead. A plain condition, and
 * a reference the parent could not resolve are preserved unless a conflicting
 * preset requires retaining the unresolved marker.
 */
function bakeInheritedCondition(
  key: ConditionKey,
  supplied: { readonly value: unknown; readonly fromDepth: number },
  writingRoot: (depth: number) => PromptFile,
  projection: Record<string, unknown>,
  copiedPresets: Set<string>
): unknown {
  const resolved = structuredClone(supplied.value);
  const written = (writingRoot(supplied.fromDepth) as Record<string, unknown>)[
    key
  ];
  if (!isRecord(written) || typeof written.use !== "string") {
    return resolved;
  }
  const name = written.use;
  if (
    isRecord(resolved) &&
    typeof resolved.use === "string" &&
    isReferenceUnresolvedInParent({ use: resolved.use })
  ) {
    const own = projection[PROMPT_PROPERTIES.CONDITIONS] as
      Record<string, unknown> | undefined;
    const existing = getDeclaredPreset(own, name);
    const parentPreset = getDeclaredPreset(
      writingRoot(supplied.fromDepth).conditions,
      name
    );
    return existing === undefined ||
      (parentPreset !== undefined && isDeepStrictEqual(existing, parentPreset))
      ? structuredClone(written)
      : resolved;
  }
  const preset = getDeclaredPreset(
    writingRoot(supplied.fromDepth).conditions,
    name
  );
  if (!preset) return resolved;
  const own = (projection[PROMPT_PROPERTIES.CONDITIONS] ?? {}) as Record<
    string,
    unknown
  >;
  const decision = decidePresetCarry(
    getDeclaredPreset(own, name),
    preset,
    isDeepStrictEqual
  );
  if (decision === PRESET_CARRY_DECISIONS.CARRY) {
    projection[PROMPT_PROPERTIES.CONDITIONS] = {
      ...own,
      [name]: structuredClone(preset),
    };
    copiedPresets.add(name);
  }
  return decision === PRESET_CARRY_DECISIONS.BAKE
    ? resolved
    : structuredClone(written);
}

/**
 * An inline child's root `worktree: { use }` resolves against the catalog of
 * the workflow that contains the definition (decision 4), but the extracted
 * file resolves it against its own `worktreePresets`. Write the preset into
 * that map under its name and keep the reference, unless the file already
 * holds a different preset of that name, in which case the resolved config is
 * written instead. A reference the containing workflow cannot resolve was
 * already dangling and stays as written. Returns whether a preset was added.
 */
function carryWorktreeReference(
  projection: Record<string, unknown>,
  containingCatalog: Parameters<typeof resolveWorktreePreset>[0]
): boolean {
  const reference = projection[PROMPT_PROPERTIES.WORKTREE];
  if (!isWorktreePresetReference(reference)) return false;
  const resolution = resolveWorktreePreset(containingCatalog, reference);
  if (!resolution.resolved) return false;
  const own = (projection[PROMPT_PROPERTIES.WORKTREE_PRESETS] ?? {}) as Record<
    string,
    unknown
  >;
  const decision = decidePresetCarry(
    getDeclaredPreset(own, reference.use),
    resolution.value,
    isDeepStrictEqual
  );
  if (decision === PRESET_CARRY_DECISIONS.BAKE) {
    projection[PROMPT_PROPERTIES.WORKTREE] = resolution.value;
  } else if (decision === PRESET_CARRY_DECISIONS.CARRY) {
    projection[PROMPT_PROPERTIES.WORKTREE_PRESETS] = {
      ...own,
      [reference.use]: resolution.value,
    };
    return true;
  }
  return false;
}

/** The parent an inline workflow is extracted from. */
export interface InlineExtractParent {
  /** The top-level parent's working root as it is on disk, `_runtime` included. */
  readonly workingRoot: WorkingFile;
  /**
   * The authored inline definitions between the top-level parent and the
   * wrapper, outermost first: empty for a top-level wrapper, a projection's
   * frames for a wrapper inside one.
   */
  readonly enclosing?: readonly AuthoredInlineWorkflowDefinition[];
  /** The top-level parent's authored source file, the base of its `./` references (null: dashboard-only). */
  readonly sourceDefinitionPath: string | null;
  /**
   * The file whose `vars` are the parent's authored ones when its working root
   * records no `--var` names. Defaults to `sourceDefinitionPath`; null means
   * none, so the working root's vars stand (a child run's root, whose source
   * file is its own parent's).
   */
  readonly varsSourcePath?: string | null;
}

export interface InlineExtractEnvironment {
  readonly workspaceRoot: string;
  readonly namedRoots?: readonly ResolverWorkspaceFolder[];
  readonly trustedRoots?: readonly string[];
  /** Defaults to `PromptFileLoader.populateSettingsDefaults`, as for Copy. */
  readonly settingsDefaults?: SettingsDefaultsProvider;
  /** Parses the parent's original file; pass the host's platform-backed parser. */
  readonly parser?: Pick<PromptFileParser, "parsePromptFile">;
}

/** The parts of the report a host fills in after checking approvals under the new identity. */
export type InlineExtractBuiltReport = Omit<
  InlineExtractReport,
  "pendingExternalRoots" | "unapprovedSecretGrants" | "secretGrantsChecked"
>;

export type InlineExtractBuildResult =
  | {
      readonly ok: true;
      /** The authored workflow the file holds. */
      readonly document: Record<string, unknown>;
      /** The same workflow as an inline child loads it: `document` without its file-level keys. */
      readonly definition: AuthoredInlineWorkflowDefinition;
      /** `document` serialized in the file's format, exactly as it is written. */
      readonly content: string;
      readonly report: InlineExtractBuiltReport;
    }
  | {
      readonly ok: false;
      readonly code: InlineExtractRefusalCode;
      readonly message: string;
    };

function refuse(
  code: InlineExtractRefusalCode,
  message: string
): InlineExtractBuildResult & { ok: false } {
  return { ok: false, code, message };
}

/** The file format a target path asks for, or undefined when it is not a workflow file name. */
export function extractTargetFormat(
  targetPath: string
): WorkflowFileFormat | undefined {
  switch (getCtrlYokeFileKind(targetPath)) {
    case CTRLYOKE_FILE_KINDS.WORKFLOW_YAML:
      return WORKFLOW_FILE_FORMATS.YAML;
    case CTRLYOKE_FILE_KINDS.WORKFLOW_JSON:
      return WORKFLOW_FILE_FORMATS.JSON;
    default:
      return undefined;
  }
}

/** `absolutePath` relative to the workspace root, with `/` separators. */
export function workspaceRelativeTargetPath(
  absolutePath: string,
  workspaceRoot: string
): string {
  return path
    .relative(path.resolve(workspaceRoot), absolutePath)
    .split(path.sep)
    .join("/");
}

/**
 * The parent's external-root scope as the file must carry it, or undefined
 * when it cannot be carried unchanged: a malformed value, or a root that is
 * not absolute (roots are compared as absolute paths, so a relative one would
 * not name the same directory from another file).
 */
function carriedTrust(value: unknown): InlineExtractTrust | undefined {
  if (value === undefined)
    return { scope: INLINE_EXTRACT_TRUST_SCOPES.INHERIT };
  if (value === null) return { scope: INLINE_EXTRACT_TRUST_SCOPES.NONE };
  if (
    !Array.isArray(value) ||
    !value.every((root) => typeof root === "string" && path.isAbsolute(root))
  ) {
    return undefined;
  }
  return {
    scope: INLINE_EXTRACT_TRUST_SCOPES.RESTRICTED,
    roots: [...(value as string[])],
  };
}

/**
 * The parent's authored `vars` as an extracted file may carry them: values the
 * CLI's `--var` supplied are host values, never the author's, so they are not
 * baked. A working file records those names (`_runtime.cliVarNames`); one
 * written before that record takes each value from the lineage's original
 * file (purely authored), and a name that file does not declare is dropped and
 * reported. With no original file to read (a dashboard-only lineage, which
 * cannot have `--var` values) the working vars stand.
 */
async function authoredParentVars(
  root: Record<string, unknown>,
  cliVarNames: readonly string[] | undefined,
  originalFilePath: string | null,
  parser: Pick<PromptFileParser, "parsePromptFile">
): Promise<{
  vars: Record<string, string>;
  droppedVars: string[];
  excludedCliVars: string[];
}> {
  const working = stringRecord(root.vars);
  if (cliVarNames) {
    const { root: authored, excludedCliVars } = withoutCliVars(
      root,
      cliVarNames
    );
    return {
      vars: stringRecord(authored.vars),
      droppedVars: [],
      excludedCliVars,
    };
  }
  const original = originalFilePath
    ? await parseOriginalFile(originalFilePath, parser)
    : undefined;
  if (!original) {
    return { vars: working, droppedVars: [], excludedCliVars: [] };
  }
  const authored = original.vars ?? {};
  const vars: Record<string, string> = {};
  const droppedVars: string[] = [];
  for (const name of Object.keys(working)) {
    if (Object.prototype.hasOwnProperty.call(authored, name)) {
      vars[name] = authored[name];
    } else {
      droppedVars.push(name);
    }
  }
  return { vars, droppedVars: droppedVars.sort(), excludedCliVars: [] };
}

/** The string-valued entries of a `vars` map. */
function stringRecord(value: unknown): Record<string, string> {
  return isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
      )
    : {};
}

async function parseOriginalFile(
  filePath: string,
  parser: Pick<PromptFileParser, "parsePromptFile">
): Promise<PromptFile | undefined> {
  try {
    // A missing file is the ordinary dashboard-only case: no parse, no error.
    if (!(await fs.promises.stat(filePath)).isFile()) return undefined;
    return (await parser.parsePromptFile(filePath)) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Check a requested target: workspace-relative, a `.ctrlyoke.yaml`/`.yml`/
 * `.json` name, inside the workspace even after following symlinks, and not
 * in run storage. Resolves to the absolute path and its format.
 */
export async function resolveExtractTargetPath(
  targetPath: string,
  workspaceRoot: string
): Promise<
  | { ok: true; absolutePath: string; format: WorkflowFileFormat }
  | (InlineExtractBuildResult & { ok: false })
> {
  const invalid = (reason: string) =>
    refuse(
      INLINE_EXTRACT_REFUSAL_CODES.INVALID_TARGET,
      `"${targetPath}" ${reason}.`
    );
  const trimmed = targetPath.trim();
  if (!trimmed || path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    return invalid("is not a workspace-relative path");
  }
  const format = extractTargetFormat(trimmed);
  if (!format) {
    return invalid(
      "is not a workflow file name (.ctrlyoke.yaml, .ctrlyoke.yml or .ctrlyoke.json)"
    );
  }
  const root = path.resolve(workspaceRoot);
  const absolutePath = path.resolve(root, trimmed);
  if (
    pathsEqual(absolutePath, root) ||
    relativePathEscapes(path.relative(root, absolutePath))
  ) {
    return invalid("is outside the workspace");
  }
  if (isPathWithinDirectory(absolutePath, WorkflowPaths.runsRoot(root))) {
    return invalid("is inside ctrlyoke's run storage");
  }
  // The nearest existing ancestor decides where the write lands.
  let existing = path.dirname(absolutePath);
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
    existing = path.dirname(existing);
  }
  if (
    !isPathWithinDirectory(
      await realpathOrResolved(existing),
      await realpathOrResolved(root)
    )
  ) {
    return invalid("resolves outside the workspace");
  }
  return { ok: true, absolutePath, format };
}

/**
 * A free target for a wrapper's extracted workflow: beside the parent's file
 * when it is in the workspace, else in `.ctrlyoke/`, named from `name`, in
 * the parent's format (YAML unless the parent is JSON). Workspace-relative.
 */
export function proposeExtractTargetPath(
  workspaceRoot: string,
  parentSourceDefinitionPath: string | null,
  name: string | undefined
): string {
  const root = path.resolve(workspaceRoot);
  const parentDir =
    parentSourceDefinitionPath &&
    isPathWithinDirectory(path.resolve(parentSourceDefinitionPath), root)
      ? path.dirname(path.resolve(parentSourceDefinitionPath))
      : path.join(root, PATH_CONSTANTS.CTRLYOKE_DIR);
  const extension =
    parentSourceDefinitionPath &&
    extractTargetFormat(parentSourceDefinitionPath) ===
      WORKFLOW_FILE_FORMATS.JSON
      ? ".ctrlyoke.json"
      : ".ctrlyoke.yaml";
  const stem = slugifyWorktreeName(name?.trim() || "extracted-workflow");
  for (let suffix = 1; ; suffix++) {
    const candidate = path.join(
      parentDir,
      `${stem}${suffix === 1 ? "" : `-${suffix}`}${extension}`
    );
    if (!fs.existsSync(candidate)) {
      return workspaceRelativeTargetPath(candidate, root);
    }
  }
}

/**
 * Build the workflow file **Extract to file…** writes for an inline
 * definition (I12), and the report its confirmation shows. Pure apart from
 * reads: writes nothing.
 *
 * The file is the authored inline definition, plus what the inline child
 * inherited from its parent and a file child would not (D11): each inherited
 * execution key the inline root omits (explicit `null` clears included), an
 * addressed `priorContext` and an inherited `maxSteps`, and every inherited
 * variable the inline root does not override, unpruned. The parent root is
 * its working root minus the keys settings filled in
 * (`_runtime.settingsDefaultedKeys`, or Copy's guess when the file has no such
 * record), and minus `--var` values (`_runtime.cliVarNames`, or the original
 * file's vars when there is no record), so host values are never baked. The parent's external-root
 * restriction is carried verbatim (`null` included) and no approval moves
 * with it; a restriction that cannot be carried unchanged is refused. Paths
 * are rebased from the parent's definition base (none for a dashboard-only
 * parent) to the new file's directory. A single-step shorthand is written in
 * the `steps:` form, which every workflow file accepts.
 */
export async function buildExtractedWorkflowFile(
  definition: AuthoredInlineWorkflowDefinition,
  parent: InlineExtractParent,
  targetFilePath: string,
  environment: InlineExtractEnvironment
): Promise<InlineExtractBuildResult> {
  const workspaceRoot = path.resolve(environment.workspaceRoot);
  const absoluteTarget = path.resolve(workspaceRoot, targetFilePath);
  const format = extractTargetFormat(absoluteTarget);
  if (!format) {
    return refuse(
      INLINE_EXTRACT_REFUSAL_CODES.INVALID_TARGET,
      `"${targetFilePath}" is not a workflow file name.`
    );
  }

  const standalone = await buildStandaloneInlineWorkflow(
    definition,
    parent,
    environment
  );
  if (!standalone.ok) return standalone;
  const { definition: rebased, unresolvable } =
    await rebaseInlineDefinitionPaths(
      standalone.definition,
      parent.sourceDefinitionPath ?? undefined,
      workspaceRoot,
      {
        namedRoots: environment.namedRoots,
        trustedRoots: environment.trustedRoots,
        targetBaseDir: path.dirname(absoluteTarget),
      }
    );
  const document = standaloneWorkflowDocument(rebased, standalone.report.trust);

  const parentDir = parent.sourceDefinitionPath
    ? path.dirname(path.resolve(parent.sourceDefinitionPath))
    : undefined;
  const workflowReference = destinationPromptFileReference(
    absoluteTarget,
    workspaceRoot,
    environment.namedRoots,
    parentDir
  );
  // The parent resolves the reference before any other candidate; anything
  // else would make the step run a different file than the one written.
  const firstCandidate = new PromptFileResolver({
    workspaceRoot,
    namedRoots: environment.namedRoots,
    trustedRoots: environment.trustedRoots ?? [workspaceRoot],
  }).getCandidatePaths(
    workflowReference,
    parent.sourceDefinitionPath ?? undefined,
    false
  )[0];
  if (!firstCandidate || !pathsEqual(firstCandidate, absoluteTarget)) {
    return refuse(
      INLINE_EXTRACT_REFUSAL_CODES.INVALID_TARGET,
      `The parent cannot reference "${targetFilePath}" by a path that resolves to it.`
    );
  }

  return {
    ok: true,
    document,
    definition: rebased,
    content: serializeWorkflowDocument(document, format),
    report: {
      filePath: workspaceRelativeTargetPath(absoluteTarget, workspaceRoot),
      format,
      workflowReference,
      ...standalone.report,
      unresolvableReferences: unresolvable,
    },
  };
}

/** What {@link buildStandaloneInlineWorkflow} reports about the definition it built. */
export type StandaloneInlineWorkflowReport = Pick<
  InlineExtractBuiltReport,
  | "addedKeys"
  | "addedVars"
  | "droppedDefaultedKeys"
  | "defaultedKeysInferred"
  | "droppedVars"
  | "excludedCliVars"
  | "trust"
>;

export type StandaloneInlineWorkflowResult =
  | {
      readonly ok: true;
      /**
       * The inline definition with what it inherited written in. Its paths are
       * still spelled from the parent's definition base.
       */
      readonly definition: AuthoredInlineWorkflowDefinition;
      readonly report: StandaloneInlineWorkflowReport;
    }
  | (InlineExtractBuildResult & { ok: false });

/**
 * An inline definition made standalone: the definition, plus what the inline
 * child inherited from its parent and a file child would not (see
 * {@link buildExtractedWorkflowFile}, which adds the path rebase and the
 * parent's reference to the new file). **Extract to file…** writes it as a
 * new file the parent then points at; Save writes it as a copy. Pure apart
 * from reads.
 */
export async function buildStandaloneInlineWorkflow(
  definition: AuthoredInlineWorkflowDefinition,
  parent: InlineExtractParent,
  environment: Pick<InlineExtractEnvironment, "settingsDefaults" | "parser">
): Promise<StandaloneInlineWorkflowResult> {
  // The parent's authored root: without `_runtime` and the keys settings
  // filled in. A file with no record of them gets Copy's fallback, and the
  // keys it drops are reported as guessed.
  const {
    root: authoredRoot,
    droppedDefaultedKeys,
    defaultedKeysInferred,
  } = withoutSettingsDefaults(
    { ...parent.workingRoot },
    environment.settingsDefaults ?? PromptFileLoader.populateSettingsDefaults
  );
  const {
    vars: parentVars,
    droppedVars,
    excludedCliVars,
  } = await authoredParentVars(
    authoredRoot,
    recordedCliVarNames(parent.workingRoot),
    parent.varsSourcePath !== undefined
      ? parent.varsSourcePath
      : parent.sourceDefinitionPath,
    environment.parser ?? new PromptFileParser()
  );
  const { vars: _workingVars, ...rootWithoutVars } = authoredRoot;
  void _workingVars;
  const topLevelRoot = {
    ...rootWithoutVars,
    ...(Object.keys(parentVars).length > 0 && {
      [PROMPT_PROPERTIES.VARS]: parentVars,
    }),
  } as PromptFile;
  const trust = carriedTrust(topLevelRoot.trustedExternalRoots);
  if (!trust) {
    return refuse(
      INLINE_EXTRACT_REFUSAL_CODES.TRUST_SCOPE_UNAVAILABLE,
      "The parent's trusted external roots cannot be carried into a file unchanged, so the extracted workflow would not keep the same access."
    );
  }

  const levels = [...(parent.enclosing ?? []), definition];
  const inherited = computeInlineInheritedLayer(topLevelRoot, levels);
  // The root that wrote an inherited key: the top-level root (depth 0) or an
  // enclosing inline definition (depth N is `levels[N - 1]`).
  const writingRoot = (depth: number): PromptFile =>
    depth === 0 ? topLevelRoot : projectInlineDefinition(levels[depth - 1]);
  /** Names of parent presets copied into the new file's `conditions`. */
  const copiedPresets = new Set<string>();
  const projection = projectInlineDefinition(definition) as Record<
    string,
    unknown
  >;
  // A shorthand's own step keys are what it runs with; a key it sets needs
  // no inherited value.
  const shorthandStep = isMultiStepInlineDefinition(definition)
    ? undefined
    : (definition as Record<string, unknown>);
  const addedKeys: string[] = [];
  for (const key of BAKED_ROOT_KEYS) {
    const supplied = inherited[key as keyof typeof inherited];
    if (
      !supplied ||
      projection[key] !== undefined ||
      shorthandStep?.[key] !== undefined
    ) {
      continue;
    }
    projection[key] = isConditionKey(key)
      ? bakeInheritedCondition(
          key,
          supplied,
          writingRoot,
          projection,
          copiedPresets
        )
      : structuredClone(supplied.value);
    addedKeys.push(key);
  }
  if (copiedPresets.size > 0) addedKeys.push(PROMPT_PROPERTIES.CONDITIONS);
  // The containing workflow is the nearest enclosing definition, else the
  // top-level parent, whose working root carries any settings-seeded presets.
  const containing =
    levels.length > 1
      ? projectInlineDefinition(levels[levels.length - 2])
      : parent.workingRoot;
  if (carryWorktreeReference(projection, containing.worktreePresets)) {
    addedKeys.push(PROMPT_PROPERTIES.WORKTREE_PRESETS);
  }
  const inheritedVars = (inherited.vars?.value ?? {}) as Record<string, string>;
  const ownVars = (projection[PROMPT_PROPERTIES.VARS] ?? {}) as Record<
    string,
    string
  >;
  const addedVars = Object.keys(inheritedVars).filter(
    (name) => !Object.prototype.hasOwnProperty.call(ownVars, name)
  );
  if (addedVars.length > 0) {
    projection[PROMPT_PROPERTIES.VARS] = {
      ...ownVars,
      ...Object.fromEntries(
        addedVars.map((name) => [name, inheritedVars[name]])
      ),
    };
  }

  // A multi-step "original" keeps the `steps:` form for a shorthand.
  const authored = toAuthoredInlineDefinition(
    projection as PromptFile,
    isMultiStepInlineDefinition(definition) ? definition : { steps: [] }
  );
  return {
    ok: true,
    definition: authored,
    report: {
      addedKeys,
      addedVars,
      droppedDefaultedKeys,
      defaultedKeysInferred,
      droppedVars,
      excludedCliVars,
      trust,
    },
  };
}

/**
 * A standalone inline definition as a workflow file's document: the schema
 * version, its root keys, the parent's external-root scope, then its steps
 * and final step. A single-step shorthand comes out in the `steps:` form.
 */
export function standaloneWorkflowDocument(
  definition: AuthoredInlineWorkflowDefinition,
  trust: InlineExtractTrust
): Record<string, unknown> {
  // The authored write boundary for linked steps. A step inside resolves
  // against the definition's own map, which the file keeps; a single-step
  // root linked to the parent's map has no map to resolve against in a file
  // of its own, so it is written in full.
  const { steps, finalStep, ...rootKeys } = collapseLinkedStepsLogged(
    definition,
    "Extract",
    {
      inlineRoot: true,
    }
  ) as Record<string, unknown>;
  return {
    schemaVersion:
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.WORKFLOW_DEFINITION],
    ...rootKeys,
    ...(trust.scope === INLINE_EXTRACT_TRUST_SCOPES.NONE && {
      [PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS]: null,
    }),
    ...(trust.scope === INLINE_EXTRACT_TRUST_SCOPES.RESTRICTED && {
      [PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS]: [...trust.roots],
    }),
    ...(steps !== undefined && { steps }),
    ...(finalStep !== undefined && { finalStep }),
  };
}
