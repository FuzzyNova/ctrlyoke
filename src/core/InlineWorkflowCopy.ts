import * as fs from "fs";
import * as path from "path";
import { isDeepStrictEqual } from "util";
import type {
  AuthoredInlineWorkflowDefinition,
  InlineCopyReport,
  InlineCopySourceUsed,
  PromptFile,
  RunRef,
  WorkflowKey,
  WorktreeConfig,
  WorktreePresets,
  WorkflowLineageDescriptor,
} from "../types/CtrlYokeTypes";
import {
  INLINE_COPY_REFUSAL_CODES,
  INLINE_COPY_SOURCE_KINDS,
  PROMPT_PROPERTIES,
  type InlineCopyRefusalCode,
} from "../types/DashboardConstants";
import { isRecord } from "../utils/JsonTypeGuards";
import {
  isUntrustedRunDefinition,
  verifyRunDefinitionFile,
} from "../utils/RunDefinitionAnchor";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import { WorkflowLineageRepository } from "./orchestration/WorkflowLineageRepository";
import { PromptFileLoader } from "./orchestration/PromptFileLoader";
import { authoredWorkingRoot } from "./InlineInheritedLayer";
import { PromptFileParser } from "./PromptFileParser";
import { withResolvedWorktreeReference } from "../types/WorktreePresetResolver";
import { expandStepPresetReferences } from "../types/StepPresetLinks";
import {
  buildAuthoredWorkflow,
  copyAuthoredInlineDefinition,
} from "./WorkflowStepSanitizer";
import { rebaseInlineDefinitionPaths } from "./WorkflowStepPathRebaser";
import { WORKFLOW_YAML_SCHEMA, loadYamlDocument } from "./WorkflowYamlSchema";

/**
 * The file-level root keys an inline definition rejects (I2 and "Schema"):
 * dropped from a copy and reported. The rest of the schema's forbidden list
 * is working-file bookkeeping, which a copy strips without comment.
 */
export const INLINE_COPY_DROPPED_FILE_KEYS = [
  "$schema",
  "schemaVersion",
  PROMPT_PROPERTIES.TEMPLATE_META,
  PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
] as const;

export type { InlineCopyReport, InlineCopySourceUsed };

/** The lineage to copy: its key and the state root its run storage lives under. */
export interface InlineCopySource {
  readonly stateRoot: string;
  readonly workflowKey: WorkflowKey;
}

/** Settings defaults for the explicit values given, as the loader computes them. */
export type SettingsDefaultsProvider = (
  explicitValues: Record<string, unknown>
) => Record<string, unknown>;

export interface InlineCopyEnvironment {
  /** Primary workspace root, for resolving and spelling references. */
  readonly workspaceRoot: string;
  readonly namedRoots?: readonly ResolverWorkspaceFolder[];
  readonly trustedRoots?: readonly string[];
  /** Defaults to `PromptFileLoader.populateSettingsDefaults`. */
  readonly settingsDefaults?: SettingsDefaultsProvider;
  /** Parses `originalFile`; pass the host's platform-backed parser. */
  readonly parser?: Pick<PromptFileParser, "parsePromptFile">;
  readonly lineageRepository?: Pick<
    WorkflowLineageRepository,
    "readDescriptor"
  >;
}

export type InlineCopyResult =
  | {
      readonly ok: true;
      readonly definition: AuthoredInlineWorkflowDefinition;
      readonly report: InlineCopyReport;
    }
  | {
      readonly ok: false;
      readonly code: InlineCopyRefusalCode;
      readonly message: string;
    };

interface SelectedSource {
  readonly used: InlineCopySourceUsed;
  /** The authored root, before conversion to the inline shape. */
  readonly root: Record<string, unknown>;
  readonly name?: string;
  readonly droppedFileKeys: string[];
  readonly droppedDefaultedKeys: string[];
  readonly defaultedKeysInferred: boolean;
  /** Variable names left out because the CLI's `--var` supplied them. */
  readonly excludedCliVars: string[];
  /** Where the source's `./`/`../` references are relative to. */
  readonly sourceDefinitionPath?: string;
}

/**
 * Copy a lineage's definition into an authored inline definition (plan,
 * "Existing workflow: copy into inline"). The source is the lineage's
 * `originalFile` when it still exists and parses (it is purely authored, so
 * no settings default or CLI `--var` leaks in), otherwise its head working
 * file minus the keys the loader defaulted from settings. Runtime metadata,
 * working-file bookkeeping and the file-level keys inline rejects are
 * dropped, and paths are rebased for a parent whose file sits in
 * `targetBaseDir` (`null`: a dashboard-only parent with no file base).
 */
export async function buildInlineCopy(
  source: InlineCopySource,
  targetBaseDir: string | null,
  environment: InlineCopyEnvironment
): Promise<InlineCopyResult> {
  const repository =
    environment.lineageRepository ?? new WorkflowLineageRepository();
  let descriptor: WorkflowLineageDescriptor;
  try {
    descriptor = await repository.readDescriptor(
      source.stateRoot,
      source.workflowKey
    );
  } catch {
    return refuse(
      INLINE_COPY_REFUSAL_CODES.LINEAGE_NOT_FOUND,
      `Workflow "${source.workflowKey}" was not found.`
    );
  }

  const fromOriginal = descriptor.originalFile
    ? await selectSourceFile(
        path.resolve(environment.workspaceRoot, descriptor.originalFile),
        descriptor.workflowName,
        environment
      )
    : undefined;
  const selected =
    fromOriginal && typeof fromOriginal !== "string"
      ? fromOriginal
      : await selectHead(source, descriptor, environment);
  if ("code" in selected) return selected;
  return finishCopy(selected, targetBaseDir, environment);
}

/**
 * Copy a workflow *file* into an authored inline definition (**Inline a
 * copy**), through the same conversion, rebasing and report as
 * {@link buildInlineCopy}. `filePath` is absolute, or relative to the
 * workspace root; the caller resolves the step's `workflow` reference first.
 * A file that is missing or does not parse is a typed refusal (it is the
 * user's current reference, so there is no head to fall back to).
 */
export async function buildInlineCopyFromFile(
  filePath: string,
  targetBaseDir: string | null,
  environment: InlineCopyEnvironment
): Promise<InlineCopyResult> {
  const absolutePath = path.resolve(environment.workspaceRoot, filePath);
  const selected = await selectSourceFile(absolutePath, undefined, environment);
  if (typeof selected === "string") {
    return refuse(
      selected,
      selected === INLINE_COPY_REFUSAL_CODES.FILE_NOT_FOUND
        ? `Workflow file "${filePath}" was not found.`
        : `Workflow file "${filePath}" could not be read as a workflow.`
    );
  }
  return finishCopy(selected, targetBaseDir, environment);
}

/** Convert a selected source to the inline shape, rebase its paths and report. */
async function finishCopy(
  selected: SelectedSource,
  targetBaseDir: string | null,
  environment: InlineCopyEnvironment
): Promise<InlineCopyResult> {
  const trustRoots = selected.root[PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS];
  // A root `worktree: { use }` named a preset in the source's own catalog, but
  // an inline child's root reference resolves against its parent's catalog,
  // which Copy cannot see (it writes nothing). Bake the resolved config so
  // the copy never dangles; leave an unresolved reference as written.
  const source = withResolvedWorktreeReference(
    selected.root as { worktree?: WorktreeConfig },
    selected.root[PROMPT_PROPERTIES.WORKTREE_PRESETS] as
      WorktreePresets | undefined
  ) as Record<string, unknown>;
  // The copy becomes an in-memory inline body, so its linked steps (written
  // as references by the Save conversion) are expanded again against the
  // copy's own map, which the conversion keeps.
  const authored = expandStepPresetReferences(
    copyAuthoredInlineDefinition(buildAuthoredWorkflow(source, selected.name)),
    { inlineRoot: true }
  ) as AuthoredInlineWorkflowDefinition;
  const { definition, unresolvable } = await rebaseInlineDefinitionPaths(
    authored,
    selected.sourceDefinitionPath,
    environment.workspaceRoot,
    {
      namedRoots: environment.namedRoots,
      trustedRoots: environment.trustedRoots,
      targetBaseDir,
    }
  );
  return {
    ok: true,
    definition,
    report: {
      source: selected.used,
      droppedFileKeys: selected.droppedFileKeys,
      ...(trustRoots !== undefined && {
        droppedTrustedExternalRoots: trustRoots as string[] | null,
      }),
      droppedDefaultedKeys: selected.droppedDefaultedKeys,
      defaultedKeysInferred: selected.defaultedKeysInferred,
      excludedCliVars: selected.excludedCliVars,
      unresolvableReferences: unresolvable,
    },
  };
}

function refuse(
  code: InlineCopyRefusalCode,
  message: string
): InlineCopyResult & { ok: false } {
  return { ok: false, code, message };
}

function presentFileKeys(root: Record<string, unknown>): string[] {
  return INLINE_COPY_DROPPED_FILE_KEYS.filter((key) => key in root);
}

/**
 * An authored workflow file as a copy source: the selected source, or the
 * refusal code (`FILE_NOT_FOUND`, `FILE_UNPARSEABLE`) saying why it is not
 * one. A lineage falls back to its head on either.
 */
async function selectSourceFile(
  filePath: string,
  fallbackName: string | undefined,
  environment: InlineCopyEnvironment
): Promise<SelectedSource | InlineCopyRefusalCode> {
  // A working file is never authored content.
  if (WorkflowPaths.parseWorkingFileAddressFromPath(filePath)) {
    return INLINE_COPY_REFUSAL_CODES.FILE_UNPARSEABLE;
  }
  try {
    if (!(await fs.promises.stat(filePath)).isFile()) {
      return INLINE_COPY_REFUSAL_CODES.FILE_NOT_FOUND;
    }
  } catch {
    return INLINE_COPY_REFUSAL_CODES.FILE_NOT_FOUND;
  }
  const parser = environment.parser ?? new PromptFileParser();
  let parsed: Awaited<ReturnType<PromptFileParser["parsePromptFile"]>>;
  try {
    parsed = await parser.parsePromptFile(filePath);
  } catch {
    return INLINE_COPY_REFUSAL_CODES.FILE_UNPARSEABLE;
  }
  if (!parsed) return INLINE_COPY_REFUSAL_CODES.FILE_UNPARSEABLE;
  const rawKeys = await readRawRootKeys(filePath);
  const droppedFileKeys = presentFileKeys(
    rawKeys ?? {
      // The parser keeps template metadata only as a flag.
      ...(parsed.outerTemplate && { [PROMPT_PROPERTIES.TEMPLATE_META]: true }),
      ...(parsed.trustedExternalRoots !== undefined && {
        [PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS]: true,
      }),
    }
  );
  return {
    used: { kind: INLINE_COPY_SOURCE_KINDS.FILE, path: filePath },
    root: parsed as unknown as Record<string, unknown>,
    name: parsed.name ?? fallbackName,
    droppedFileKeys,
    droppedDefaultedKeys: [],
    defaultedKeysInferred: false,
    excludedCliVars: [],
    sourceDefinitionPath: filePath,
  };
}

/**
 * The root of a YAML/JSON workflow file as written. The parser drops
 * `$schema` and always sets `schemaVersion`, so it cannot say which keys the
 * author wrote. A `.prompt.md` file has no such keys in its frontmatter
 * schema, so it is not read twice.
 */
async function readRawRootKeys(
  filePath: string
): Promise<Record<string, unknown> | undefined> {
  if (path.extname(filePath).toLowerCase() === ".md") return undefined;
  try {
    const document = loadYamlDocument(
      await fs.promises.readFile(filePath, "utf8"),
      { schema: WORKFLOW_YAML_SCHEMA }
    );
    return isRecord(document) ? document : undefined;
  } catch {
    return undefined;
  }
}

/** The head working file (`latestRunRef` run, else the draft), minus defaults. */
async function selectHead(
  source: InlineCopySource,
  descriptor: WorkflowLineageDescriptor,
  environment: InlineCopyEnvironment
): Promise<SelectedSource | (InlineCopyResult & { ok: false })> {
  const candidates: Array<{ workingFilePath: string; runRef?: RunRef }> = [];
  if (descriptor.latestRunRef) {
    candidates.push({
      workingFilePath: WorkflowPaths.runFilePath(
        source.stateRoot,
        source.workflowKey,
        descriptor.latestRunRef
      ),
      runRef: descriptor.latestRunRef,
    });
  }
  candidates.push({
    workingFilePath: WorkflowPaths.draftFilePath(
      source.stateRoot,
      source.workflowKey
    ),
  });
  for (const candidate of candidates) {
    const verified = await verifyRunDefinitionFile(candidate.workingFilePath);
    if (!verified) continue;
    if (isUntrustedRunDefinition(verified.verdict)) {
      return refuse(
        INLINE_COPY_REFUSAL_CODES.DEFINITION_UNTRUSTED,
        `The definition of "${descriptor.workflowName}" was changed outside ctrlyoke. Review it before copying.`
      );
    }
    const workingRoot = expandStepPresetReferences(verified.workingFile);
    const defaulted = withoutSettingsDefaults(
      { ...workingRoot },
      environment.settingsDefaults ?? PromptFileLoader.populateSettingsDefaults
    );
    const { droppedDefaultedKeys, defaultedKeysInferred } = defaulted;
    // `--var` values are host values too: a head with no original file to
    // read gives them up by the names its working file recorded.
    const { root, excludedCliVars } = withoutCliVars(
      defaulted.root,
      recordedCliVarNames(workingRoot)
    );
    return {
      used: {
        kind: INLINE_COPY_SOURCE_KINDS.HEAD,
        workingFilePath: candidate.workingFilePath,
        ...(candidate.runRef && { runRef: candidate.runRef }),
      },
      root,
      name: descriptor.workflowName,
      droppedFileKeys: presentFileKeys({ ...workingRoot }),
      droppedDefaultedKeys,
      defaultedKeysInferred,
      excludedCliVars,
      ...(descriptor.originalFile && {
        sourceDefinitionPath: path.resolve(
          environment.workspaceRoot,
          descriptor.originalFile
        ),
      }),
    };
  }
  return refuse(
    INLINE_COPY_REFUSAL_CODES.DEFINITION_NOT_FOUND,
    `"${descriptor.workflowName}" has no draft or run definition to copy.`
  );
}

/**
 * A working root without the keys the loader filled from settings. The
 * recorded `_runtime.settingsDefaultedKeys` names them; a file written before
 * that record existed has none, so each key equal to what settings would
 * supply today is taken to be a default. The harness is compared first,
 * because the defaults of the model and arguments depend on it.
 */
export function withoutSettingsDefaults(
  workingRoot: Record<string, unknown>,
  settingsDefaults: SettingsDefaultsProvider
): {
  root: Record<string, unknown>;
  droppedDefaultedKeys: string[];
  defaultedKeysInferred: boolean;
} {
  const runtime = workingRoot[PROMPT_PROPERTIES.RUNTIME];
  const recorded = isRecord(runtime)
    ? runtime.settingsDefaultedKeys
    : undefined;
  if (Array.isArray(recorded)) {
    const root = authoredWorkingRoot(
      workingRoot as unknown as PromptFile
    ) as unknown as Record<string, unknown>;
    return {
      root,
      droppedDefaultedKeys: recorded.filter(
        (key): key is string => typeof key === "string" && key in workingRoot
      ),
      defaultedKeysInferred: false,
    };
  }
  const root = { ...workingRoot };
  delete root[PROMPT_PROPERTIES.RUNTIME];
  const harness = root[PROMPT_PROPERTIES.HARNESS];
  const defaults: Record<string, unknown> = {
    ...settingsDefaults(
      harness === undefined ? {} : { [PROMPT_PROPERTIES.HARNESS]: harness }
    ),
    [PROMPT_PROPERTIES.HARNESS]: settingsDefaults({})[
      PROMPT_PROPERTIES.HARNESS
    ],
  };
  const dropped = Object.keys(defaults).filter(
    (key) =>
      key in root &&
      defaults[key] !== undefined &&
      isDeepStrictEqual(root[key], defaults[key])
  );
  for (const key of dropped) delete root[key];
  return {
    root,
    droppedDefaultedKeys: dropped.sort(),
    defaultedKeysInferred: true,
  };
}

/**
 * The `vars` names the CLI's `--var` supplied, as a working root records them
 * (`_runtime.cliVarNames`). Undefined for a file written before the record
 * existed, which cannot say; an empty list says there were none.
 */
export function recordedCliVarNames(workingRoot: {
  _runtime?: unknown;
}): readonly string[] | undefined {
  const runtime = workingRoot._runtime;
  const names = isRecord(runtime) ? runtime.cliVarNames : undefined;
  return Array.isArray(names)
    ? names.filter((name): name is string => typeof name === "string")
    : undefined;
}

/**
 * `vars` without the names the CLI supplied, and the recorded names that were
 * in it (names only; the host's values are never carried). Shared by Copy's
 * head fallback and Extract so the two cannot disagree. A `vars` the exclusion
 * empties is left out of the root.
 */
export function withoutCliVars(
  root: Record<string, unknown>,
  recorded: readonly string[] | undefined
): { root: Record<string, unknown>; excludedCliVars: string[] } {
  const vars = root[PROMPT_PROPERTIES.VARS];
  if (!recorded || recorded.length === 0 || !isRecord(vars)) {
    return { root, excludedCliVars: [] };
  }
  const excluded = new Set(recorded);
  const excludedCliVars = Object.keys(vars)
    .filter((name) => excluded.has(name))
    .sort();
  if (excludedCliVars.length === 0) return { root, excludedCliVars };
  const kept = Object.fromEntries(
    Object.entries(vars).filter(([name]) => !excluded.has(name))
  );
  const { [PROMPT_PROPERTIES.VARS]: _vars, ...rest } = root;
  void _vars;
  return {
    root: Object.keys(kept).length > 0 ? { ...rest, vars: kept } : rest,
    excludedCliVars,
  };
}
