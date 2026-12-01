import * as path from "path";
import type {
  AuthoredInlineWorkflowDefinition,
  EndCondition,
  WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  PROMPT_FILE_RESOLUTION_STATUSES,
  PROMPT_PROPERTIES,
  STEP_TYPES,
  UNRESOLVABLE_REFERENCE_REASONS,
  type UnresolvableReferenceReason,
} from "../types/DashboardConstants";
import { parseAllFileReferences } from "../utils/FileReferenceParser";
import { visitInlineDefinitionBoundaries } from "../utils/InlineWorkflowDefinitionWalker";
import { isRecord } from "../utils/JsonTypeGuards";
import {
  isPathWithinAnyDirectory,
  relativePathEscapes,
} from "../utils/PathSecurity";
import {
  getTrustedSourceDefinitionDir,
  resolveReferencePath,
  type ResolverWorkspaceFolder,
} from "../platform/WorkspaceRootResolver";
import { PromptFileResolver } from "./PromptFileResolver";
import {
  quoteReferenceField,
  quoteReferencePath,
} from "../utils/ContextReferenceBuilder";

/** A reference a rebase had to leave as written, with where it sits. */
export interface UnresolvableReference {
  /** JSON pointer of the field holding it, from the rebased value's root. */
  readonly pointer: string;
  /** The reference token (or prompt/workflow path) exactly as written. */
  readonly reference: string;
  readonly reason: UnresolvableReferenceReason;
}

interface PathRebaseOptions {
  namedRoots?: readonly ResolverWorkspaceFolder[];
  trustedRoots?: readonly string[];
}

/** The prompt-bearing fields of an end condition, which may hold references. */
const RETRY_PROMPT_FIELDS = [
  "retryPrompt",
  "passRetryPrompt",
] as const satisfies readonly (keyof EndCondition)[];

/**
 * Where rebased paths are spelled from. `contextBaseDir` set: a `./`/`../`
 * context reference stays definition-relative, from that directory;
 * otherwise it becomes workspace-relative. `promptBaseDir` set: a standalone
 * prompt or workflow file path is relative to it; otherwise it is a `./`
 * workspace path. `requireWorkspaceSpelling`: the target has no file base, so
 * a path outside every root is reported instead of written absolute.
 * `report`: list references left as written in `unresolvable`.
 */
interface RebaseTarget {
  readonly contextBaseDir?: string;
  readonly promptBaseDir?: string;
  readonly requireWorkspaceSpelling: boolean;
  readonly report: boolean;
}

/**
 * Rebases the source-file-relative paths of workflow structure. Visits every
 * step and definition boundary (root defaults, queue, parallel members,
 * `finalStep` and nested inline definitions), rewriting only the prompt, the
 * end condition's retry prompts and a file child's `workflow` path; it never
 * enters a file child, and never touches script commands, hooks or worktree
 * setup. Reference kind, quoting and directory markers are kept.
 */
class WorkflowPathRebaser {
  private readonly workspaceRoot: string;
  private readonly namedRoots: readonly ResolverWorkspaceFolder[];
  private readonly sourceDefinitionDir: string | undefined;
  private readonly promptResolver: PromptFileResolver;
  readonly unresolvable: UnresolvableReference[] = [];

  constructor(
    private readonly sourceDefinitionPath: string | undefined,
    workspaceRoot: string,
    options: PathRebaseOptions,
    private readonly target: RebaseTarget
  ) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.namedRoots = options.namedRoots ?? [];
    const trustedRoots = options.trustedRoots ?? [this.workspaceRoot];
    this.sourceDefinitionDir = getTrustedSourceDefinitionDir(
      sourceDefinitionPath,
      trustedRoots
    );
    this.promptResolver = new PromptFileResolver({
      workspaceRoot: this.workspaceRoot,
      namedRoots: options.namedRoots,
      trustedRoots,
    });
  }

  /** Every boundary of `step` (itself and its nested inline definition), live. */
  collectStepNodes(
    step: Record<string, unknown>,
    pointer: string,
    into: Array<{ node: Record<string, unknown>; pointer: string }>
  ): void {
    into.push({ node: step, pointer });
    if (step[PROMPT_PROPERTIES.STEP_TYPE] !== STEP_TYPES.WORKFLOW) return;
    visitInlineDefinitionBoundaries(
      step[PROMPT_PROPERTIES.WORKFLOW_REF],
      `${pointer}/${PROMPT_PROPERTIES.WORKFLOW_REF}`,
      (boundary) => into.push(boundary)
    );
  }

  async rebaseNodes(
    nodes: ReadonlyArray<{ node: Record<string, unknown>; pointer: string }>
  ): Promise<void> {
    for (const { node, pointer } of nodes) {
      await this.rebaseNode(node, pointer);
    }
  }

  private async rebaseNode(
    node: Record<string, unknown>,
    pointer: string
  ): Promise<void> {
    const prompt = node[PROMPT_PROPERTIES.PROMPT];
    if (typeof prompt === "string") {
      node[PROMPT_PROPERTIES.PROMPT] = await this.rebaseText(
        prompt,
        `${pointer}/${PROMPT_PROPERTIES.PROMPT}`
      );
    }
    const endCondition = node[PROMPT_PROPERTIES.END_CONDITION];
    if (isRecord(endCondition)) {
      for (const field of RETRY_PROMPT_FIELDS) {
        const text = endCondition[field];
        if (typeof text !== "string") continue;
        endCondition[field] = await this.rebaseText(
          text,
          `${pointer}/${PROMPT_PROPERTIES.END_CONDITION}/${field}`
        );
      }
    }
    const workflow = node[PROMPT_PROPERTIES.WORKFLOW_REF];
    if (
      node[PROMPT_PROPERTIES.STEP_TYPE] === STEP_TYPES.WORKFLOW &&
      typeof workflow === "string"
    ) {
      // A file child keeps its own contents; only the path to it moves.
      node[PROMPT_PROPERTIES.WORKFLOW_REF] = await this.rebaseFilePath(
        workflow,
        `${pointer}/${PROMPT_PROPERTIES.WORKFLOW_REF}`
      );
    }
  }

  private async rebaseText(text: string, pointer: string): Promise<string> {
    const rebasedText = this.promptResolver.looksLikePromptFilePath(text)
      ? await this.rebaseFilePath(text, pointer)
      : text;
    return this.rebaseContextReferences(rebasedText, pointer);
  }

  /** A standalone prompt-file or workflow-file path, resolved as the parser does. */
  private async rebaseFilePath(
    filePath: string,
    pointer: string
  ): Promise<string> {
    if (filePath.includes("{{")) return filePath;
    const resolved = await this.promptResolver.resolvePath(
      filePath,
      this.sourceDefinitionPath
    );
    if (
      resolved.status !== PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED ||
      !resolved.path
    ) {
      this.report(pointer, filePath, UNRESOLVABLE_REFERENCE_REASONS.NOT_FOUND);
      return filePath;
    }
    const replacement = destinationPromptFileReference(
      resolved.path,
      this.workspaceRoot,
      this.namedRoots,
      this.target.promptBaseDir
    );
    if (this.target.requireWorkspaceSpelling && path.isAbsolute(replacement)) {
      this.report(
        pointer,
        filePath,
        UNRESOLVABLE_REFERENCE_REASONS.OUTSIDE_WORKSPACE
      );
      return filePath;
    }
    return replacement;
  }

  private rebaseContextReferences(text: string, pointer: string): string {
    let rebasedText = text;
    const refs = parseAllFileReferences(rebasedText).filter((reference) => {
      const normalized = reference.path.replace(/\\/g, "/");
      return normalized.startsWith("./") || normalized.startsWith("../");
    });
    // Right to left, so each splice leaves the earlier offsets valid.
    for (const reference of [...refs].reverse()) {
      const token = rebasedText.slice(
        reference.startOffset,
        reference.endOffset
      );
      const replacement = this.rebasedContextPath(reference.path);
      if (typeof replacement !== "string") {
        if (replacement) this.report(pointer, token, replacement.reason);
        continue;
      }
      const pathOffset = token.indexOf(reference.path);
      if (pathOffset < 0) continue;
      const withMarker =
        reference.isDirectory && !replacement.endsWith("/")
          ? `${replacement}/`
          : replacement;
      // A bare `./Makefile` stops parsing once it loses its `./` marker, and
      // an absolute fallback may add a drive colon or spaces, so re-quote
      // an originally unquoted path with its reference kind's rule.
      const wasQuoted = token[pathOffset - 1] === '"';
      const rebasedPath = wasQuoted
        ? withMarker
        : token.startsWith("@")
          ? quoteReferencePath(withMarker)
          : quoteReferenceField(withMarker);
      const rebasedToken =
        token.slice(0, pathOffset) +
        rebasedPath +
        token.slice(pathOffset + reference.path.length);
      rebasedText =
        rebasedText.slice(0, reference.startOffset) +
        rebasedToken +
        rebasedText.slice(reference.endOffset);
    }
    return rebasedText;
  }

  /**
   * The new spelling of a definition-relative context path; a reason when it
   * has none (reported), or undefined when it is silently left alone.
   */
  private rebasedContextPath(
    referencePath: string
  ): string | { reason: UnresolvableReferenceReason } | undefined {
    let absolutePath: string;
    try {
      absolutePath = resolveReferencePath(referencePath, {
        primaryRoot: this.workspaceRoot,
        namedRoots: this.namedRoots,
        sourceDefinitionDir: this.sourceDefinitionDir,
      }).absolutePath;
    } catch {
      // Only a `./`/`../` path with no known source location throws.
      return { reason: UNRESOLVABLE_REFERENCE_REASONS.NO_SOURCE_BASE };
    }
    if (this.target.contextBaseDir !== undefined) {
      return definitionRelativeReference(
        absolutePath,
        this.target.contextBaseDir
      );
    }
    const replacement = workspaceRelativeReference(
      absolutePath,
      this.workspaceRoot,
      this.namedRoots
    );
    if (this.target.requireWorkspaceSpelling && path.isAbsolute(replacement)) {
      return { reason: UNRESOLVABLE_REFERENCE_REASONS.OUTSIDE_WORKSPACE };
    }
    // The workspace root itself has no workspace-relative spelling.
    return replacement === "" ? undefined : replacement;
  }

  private report(
    pointer: string,
    reference: string,
    reason: UnresolvableReferenceReason
  ): void {
    if (this.target.report) {
      this.unresolvable.push({ pointer, reference, reason });
    }
  }
}

/**
 * Rebase source-file-relative paths before steps are moved into another
 * workflow. Inline references become workspace-relative; standalone prompt
 * and workflow files use a destination-relative path because the resolver
 * requires a `./`/`../` marker to distinguish a path from prompt text.
 * Nested inline definitions are rebased too; file children are not entered.
 */
export async function rebaseWorkflowStepPaths(
  steps: readonly WorkflowStep[],
  sourceDefinitionPath: string,
  workspaceRoot: string,
  options: PathRebaseOptions & {
    destinationDefinitionPath?: string;
  } = {}
): Promise<WorkflowStep[]> {
  const rebaser = new WorkflowPathRebaser(
    sourceDefinitionPath,
    workspaceRoot,
    options,
    {
      ...(options.destinationDefinitionPath && {
        promptBaseDir: path.dirname(options.destinationDefinitionPath),
      }),
      requireWorkspaceSpelling: false,
      report: false,
    }
  );
  const rebased = steps.map((step) => structuredClone(step));
  const nodes: Array<{ node: Record<string, unknown>; pointer: string }> = [];
  rebased.forEach((step, index) =>
    rebaser.collectStepNodes(
      step as unknown as Record<string, unknown>,
      `/${index}`,
      nodes
    )
  );
  await rebaser.rebaseNodes(nodes);
  return rebased;
}

/**
 * Rebase an authored inline definition copied out of `sourceDefinitionPath`
 * (undefined: the source has no file location) for a parent whose file sits
 * in `targetBaseDir`, or `null` for a dashboard-only parent with no file
 * base. With a base, `./`/`../` references stay definition-relative from it;
 * without one they get a workspace or named-root spelling. Bare and
 * named-root references are not definition-relative and are kept. A path
 * with no valid spelling is left as written and listed in `unresolvable`.
 */
export async function rebaseInlineDefinitionPaths<
  T extends AuthoredInlineWorkflowDefinition,
>(
  definition: T,
  sourceDefinitionPath: string | undefined,
  workspaceRoot: string,
  options: PathRebaseOptions & { targetBaseDir: string | null }
): Promise<{ definition: T; unresolvable: UnresolvableReference[] }> {
  const trustedRoots = options.trustedRoots ?? [path.resolve(workspaceRoot)];
  // A parent outside the trusted roots resolves no `./` at run time either.
  const targetBaseDir =
    options.targetBaseDir !== null &&
    isPathWithinAnyDirectory(path.resolve(options.targetBaseDir), trustedRoots)
      ? path.resolve(options.targetBaseDir)
      : undefined;
  const rebaser = new WorkflowPathRebaser(
    sourceDefinitionPath,
    workspaceRoot,
    { ...options, trustedRoots },
    targetBaseDir
      ? {
          contextBaseDir: targetBaseDir,
          promptBaseDir: targetBaseDir,
          requireWorkspaceSpelling: false,
          report: true,
        }
      : { requireWorkspaceSpelling: true, report: true }
  );
  const rebased = structuredClone(definition);
  const nodes: Array<{ node: Record<string, unknown>; pointer: string }> = [];
  visitInlineDefinitionBoundaries(rebased, "", (boundary) =>
    nodes.push(boundary)
  );
  await rebaser.rebaseNodes(nodes);
  return { definition: rebased, unresolvable: rebaser.unresolvable };
}

function destinationPromptFileReference(
  absolutePath: string,
  workspaceRoot: string,
  namedRoots: readonly ResolverWorkspaceFolder[] = [],
  destinationBaseDir?: string
): string {
  const resolvedPath = path.resolve(absolutePath);
  const primaryRelative = path.relative(workspaceRoot, resolvedPath);
  if (!relativePathEscapes(primaryRelative)) {
    const relative = destinationBaseDir
      ? path.relative(destinationBaseDir, resolvedPath)
      : primaryRelative;
    const portable = toPortablePath(relative);
    return portable.startsWith("../") || portable.startsWith("./")
      ? portable
      : `./${portable}`;
  }

  for (const root of namedRoots) {
    const relative = path.relative(path.resolve(root.fsPath), resolvedPath);
    if (!relativePathEscapes(relative)) {
      return toPortablePath(path.join(root.name, relative));
    }
  }
  return resolvedPath;
}

/** `absolutePath` as a `./`/`../` reference from `baseDir`, forward slashes. */
function definitionRelativeReference(
  absolutePath: string,
  baseDir: string
): string {
  const portable = toPortablePath(
    path.relative(baseDir, path.resolve(absolutePath))
  );
  if (portable === "") return "./";
  return portable === ".." || portable.startsWith("../")
    ? portable
    : `./${portable}`;
}

/**
 * `absolutePath` relative to the primary workspace root, else to the named
 * root that contains it (prefixed with that root's name), else unchanged.
 * Always uses forward slashes.
 */
export function workspaceRelativeReference(
  absolutePath: string,
  workspaceRoot: string,
  namedRoots: readonly ResolverWorkspaceFolder[] = []
): string {
  const resolvedPath = path.resolve(absolutePath);
  const primaryRelative = path.relative(workspaceRoot, resolvedPath);
  if (!relativePathEscapes(primaryRelative)) {
    return toPortablePath(primaryRelative);
  }

  for (const root of namedRoots) {
    const relative = path.relative(path.resolve(root.fsPath), resolvedPath);
    if (!relativePathEscapes(relative)) {
      return toPortablePath(path.join(root.name, relative));
    }
  }

  // The reference remains meaningful when it is outside the workspace roots,
  // and inline context resolution will still apply its normal trust checks.
  return resolvedPath;
}

function toPortablePath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}
