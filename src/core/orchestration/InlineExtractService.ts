import * as fs from "fs";
import * as path from "path";
import type {
  AuthoredInlineWorkflowDefinition,
  InlineExtractReport,
  PromptFile,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_EXTRACT_PHASES,
  INLINE_EXTRACT_REFUSAL_CODES,
  INLINE_EXTRACT_TRUST_SCOPES,
  MESSAGE_TYPES,
  NODE_ERROR_CODES,
  PROMPT_PROPERTIES,
  UNRESOLVABLE_REFERENCE_REASONS,
  type InlineExtractRefusalCode,
} from "../../types/DashboardConstants";
import type {
  ExtractInlineDefinitionMessage,
  InlineDefinitionExtractedMessage,
  InlineWrapperTarget,
  WorkflowDefinitionMutation,
} from "../../types/WebviewMessageTypes";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import { Log } from "../../utils/Log";
import { sameViewAddress } from "../../utils/WorkflowViewAddress";
import {
  buildExtractedWorkflowFile,
  proposeExtractTargetPath,
  resolveExtractTargetPath,
  workspaceRelativeTargetPath,
  type InlineExtractParent,
} from "../InlineWorkflowExtract";
import { normalizeInlineWorkflowDefinition } from "../InlineWorkflowNormalizer";

/** The wrapper an Extract request names, as the client's view shows it now. */
export interface InlineExtractWrapper {
  /** The wrapper's inline definition. */
  readonly definition: AuthoredInlineWorkflowDefinition;
  /** The wrapper step's `name`, for proposing a file name. */
  readonly name?: string;
  readonly parent: InlineExtractParent;
  /** The parent's definition was changed outside ctrlyoke (or no ctrlyoke writer recorded it). */
  readonly parentUntrusted: boolean;
}

/** What {@link InlineExtractService} needs from the host that owns the client views. */
export interface InlineExtractHost {
  /** The workspace root, which is also the state root of run storage; undefined before one is open. */
  workspaceRoot(): string | undefined;
  getViewAddress(clientId: string): WorkflowViewAddress | null;
  namedRoots(): readonly ResolverWorkspaceFolder[];
  trustedRoots(): readonly string[];
  /**
   * The wrapper `target` names in the definition `address` shows, read as it
   * stands now. Undefined when it is not a committed inline wrapper there.
   */
  readWrapper(
    clientId: string,
    address: WorkflowViewAddress,
    target: InlineWrapperTarget
  ): Promise<InlineExtractWrapper | undefined>;
  /**
   * Of `roots`, those with no recorded decision under the workflow identity
   * of the file at `identityPath` and not approved at user or workspace scope.
   */
  pendingExternalRoots(
    identityPath: string,
    roots: readonly string[]
  ): string[];
  /** Grants `workflow` declares that this workspace has not approved (the run preflight's check). */
  unapprovedSecretGrants(workflow: PromptFile): Promise<string[]>;
  /**
   * The revision and mutability check a step save runs before its write.
   * Throws when the edit would be refused.
   */
  prepareMutation(
    clientId: string,
    mutation: WorkflowDefinitionMutation
  ): Promise<void>;
  /**
   * Replace the wrapper's `workflow` with `reference` through the step-save
   * write (the projection commit inside a projection) and drop the wrapper's
   * copy provenance. Throws when the write is refused; the parent is then
   * unchanged.
   */
  replaceWrapper(
    clientId: string,
    mutation: WorkflowDefinitionMutation,
    target: InlineWrapperTarget,
    reference: string
  ): Promise<void>;
}

/** Refusal reasons a committed reference cannot be written with. */
const BLOCKING_REFERENCE_REASONS = new Set<string>([
  UNRESOLVABLE_REFERENCE_REASONS.NO_SOURCE_BASE,
  UNRESOLVABLE_REFERENCE_REASONS.OUTSIDE_WORKSPACE,
]);

type Refusal = Extract<InlineDefinitionExtractedMessage, { ok: false }>;

/**
 * Answers `EXTRACT_INLINE_DEFINITION` (I12): **Extract to file…** for one
 * wrapper step of the definition a client is viewing. `preview` builds the
 * file and its report and writes nothing. `commit` writes the new file (never
 * over an existing one), then replaces the wrapper's definition with the
 * file's path through the step-save write. If that write is refused, the
 * parent stays unchanged and the file is removed only while it is still
 * byte-identical to what this operation wrote.
 */
export class InlineExtractService {
  constructor(private readonly host: InlineExtractHost) {}

  async extract(
    clientId: string,
    request: ExtractInlineDefinitionMessage
  ): Promise<InlineDefinitionExtractedMessage> {
    const reply = {
      type: MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED,
      requestId: request.requestId,
      address: request.address,
      target: request.target,
      phase: request.phase,
    } as const;
    const refused = (
      code: InlineExtractRefusalCode,
      message: string,
      createdFile?: Refusal["createdFile"]
    ): InlineDefinitionExtractedMessage => ({
      ...reply,
      ok: false,
      code,
      message,
      ...(createdFile && { createdFile }),
    });

    const workspaceRoot = this.host.workspaceRoot();
    // A stale message after Back, or another client's address, writes nothing.
    if (
      !workspaceRoot ||
      !sameViewAddress(this.host.getViewAddress(clientId), request.address)
    ) {
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.REQUEST_REFUSED,
        "This workflow is no longer the one open here. Open it again, then extract."
      );
    }
    const wrapper = await this.host.readWrapper(
      clientId,
      request.address,
      request.target
    );
    if (!wrapper) {
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.REQUEST_REFUSED,
        "That step is no longer an inline workflow."
      );
    }
    if (wrapper.parentUntrusted) {
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.DEFINITION_UNTRUSTED,
        "This workflow's definition was changed outside ctrlyoke. Review it before extracting."
      );
    }

    const targetPath =
      request.targetPath ??
      (request.phase === INLINE_EXTRACT_PHASES.PREVIEW
        ? proposeExtractTargetPath(
            workspaceRoot,
            wrapper.parent.sourceDefinitionPath,
            wrapper.name ??
              (wrapper.definition as { name?: string }).name ??
              undefined
          )
        : undefined);
    if (!targetPath) {
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.INVALID_TARGET,
        "Choose where to write the new workflow file."
      );
    }
    const target = await resolveExtractTargetPath(targetPath, workspaceRoot);
    if (!target.ok) return refused(target.code, target.message);
    if (await pathExists(target.absolutePath)) {
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.FILE_EXISTS,
        `"${targetPath}" already exists. Choose a new file name.`
      );
    }

    const built = await buildExtractedWorkflowFile(
      wrapper.definition,
      wrapper.parent,
      target.absolutePath,
      {
        workspaceRoot,
        namedRoots: this.host.namedRoots(),
        trustedRoots: this.host.trustedRoots(),
      }
    );
    if (!built.ok) return refused(built.code, built.message);
    const { trust } = built.report;
    const report: InlineExtractReport = {
      ...built.report,
      pendingExternalRoots:
        trust.scope === INLINE_EXTRACT_TRUST_SCOPES.RESTRICTED
          ? this.host.pendingExternalRoots(target.absolutePath, trust.roots)
          : [],
      unapprovedSecretGrants: await this.unapprovedSecretGrants(built.document),
    };
    if (request.phase === INLINE_EXTRACT_PHASES.PREVIEW) {
      return { ...reply, ok: true, report, content: built.content };
    }

    // Commit.
    const blocking = report.unresolvableReferences.filter((reference) =>
      BLOCKING_REFERENCE_REASONS.has(reference.reason)
    );
    if (blocking.length > 0) {
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.UNRESOLVABLE_REFERENCES,
        `These references have no valid spelling from the new file: ${blocking
          .map((reference) => reference.reference)
          .join(", ")}`
      );
    }
    if (!request.mutation) {
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.REQUEST_REFUSED,
        "Extracting needs the revision of the workflow it edits."
      );
    }
    try {
      await this.host.prepareMutation(clientId, request.mutation);
    } catch (error) {
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.COMMIT_REFUSED,
        getErrorMessage(error)
      );
    }

    let createdDirectory: string | undefined;
    try {
      createdDirectory = await this.writeNewFile(
        target.absolutePath,
        built.content
      );
    } catch (error) {
      const exists = hasErrnoCode(error, NODE_ERROR_CODES.EEXIST);
      return refused(
        exists
          ? INLINE_EXTRACT_REFUSAL_CODES.FILE_EXISTS
          : INLINE_EXTRACT_REFUSAL_CODES.WRITE_FAILED,
        exists
          ? `"${targetPath}" already exists. Choose a new file name.`
          : `Could not write "${targetPath}": ${getErrorMessage(error)}`
      );
    }

    try {
      await this.host.replaceWrapper(
        clientId,
        request.mutation,
        request.target,
        report.workflowReference
      );
    } catch (error) {
      const removed = await removeIfUnchanged(
        target.absolutePath,
        built.content,
        createdDirectory
      );
      Log.warn(
        `[InlineExtract] the parent edit was refused; ${removed ? "removed" : "kept"} ${report.filePath}: ${getErrorMessage(error)}`
      );
      return refused(
        INLINE_EXTRACT_REFUSAL_CODES.COMMIT_REFUSED,
        removed
          ? `The workflow was not changed: ${getErrorMessage(error)}`
          : `The workflow was not changed: ${getErrorMessage(error)}. "${report.filePath}" was changed after it was written, so it was kept.`,
        {
          path: workspaceRelativeTargetPath(target.absolutePath, workspaceRoot),
          removed,
        }
      );
    }
    return { ...reply, ok: true, report, content: built.content };
  }

  /** The run preflight's secret-grant check, on the file as its child run loads it. */
  private async unapprovedSecretGrants(
    document: Record<string, unknown>
  ): Promise<string[]> {
    const authored = { ...document };
    delete authored.schemaVersion;
    delete authored[PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS];
    try {
      const { promptFile } = normalizeInlineWorkflowDefinition(
        authored as unknown as AuthoredInlineWorkflowDefinition
      );
      return await this.host.unapprovedSecretGrants(promptFile);
    } catch (error) {
      Log.debug(
        `[InlineExtract] secret-grant check skipped: ${getErrorMessage(error)}`
      );
      return [];
    }
  }

  /**
   * Create `filePath` with `content`, failing with `EEXIST` rather than
   * replacing a file. Resolves to the outermost directory it had to create
   * (undefined: none).
   */
  private async writeNewFile(
    filePath: string,
    content: string
  ): Promise<string | undefined> {
    const createdDirectory = await fs.promises.mkdir(path.dirname(filePath), {
      recursive: true,
    });
    try {
      await fs.promises.writeFile(filePath, content, {
        encoding: "utf8",
        flag: "wx",
      });
    } catch (error) {
      await removeEmptyDirectories(path.dirname(filePath), createdDirectory);
      throw error;
    }
    return createdDirectory;
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.promises.lstat(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove the file this operation wrote, but only while it still holds
 * exactly `content`: anything else is someone's edit. Also removes the
 * directories the write created, when they are empty again.
 */
async function removeIfUnchanged(
  filePath: string,
  content: string,
  createdDirectory: string | undefined
): Promise<boolean> {
  try {
    if ((await fs.promises.readFile(filePath, "utf8")) !== content) {
      return false;
    }
    await fs.promises.unlink(filePath);
  } catch (error) {
    // Already gone: nothing of this operation is left behind.
    if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return false;
  }
  await removeEmptyDirectories(path.dirname(filePath), createdDirectory);
  return true;
}

/** Remove `directory` and its ancestors up to `outermost`, stopping at the first that is not empty. */
async function removeEmptyDirectories(
  directory: string,
  outermost: string | undefined
): Promise<void> {
  if (!outermost) return;
  const stop = path.resolve(outermost);
  for (
    let current = path.resolve(directory);
    current.startsWith(stop);
    current = path.dirname(current)
  ) {
    try {
      await fs.promises.rmdir(current);
    } catch {
      return;
    }
    if (current === stop) return;
  }
}
