import * as path from "path";
import type {
  InlineCopyReport,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_COPY_REFUSAL_CODES,
  INLINE_COPY_SOURCE_KINDS,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  MESSAGE_TYPES,
  PROMPT_FILE_RESOLUTION_STATUSES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type {
  CopyInlineDefinitionMessage,
  InlineDefinitionCopiedMessage,
} from "../../types/WebviewMessageTypes";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { isPathWithinDirectory } from "../../utils/PathSecurity";
import { sameViewAddress } from "../../utils/WorkflowViewAddress";
import {
  buildInlineCopy,
  buildInlineCopyFromFile,
  type InlineCopyEnvironment,
  type InlineCopyResult,
} from "../InlineWorkflowCopy";
import { PromptFileResolver } from "../PromptFileResolver";

/**
 * The report with a source file inside the workspace spelled
 * workspace-relative (forward slashes), as the user wrote it; the
 * confirmation shows it. A file outside the workspace stays absolute.
 */
function withDisplaySourcePath(
  report: InlineCopyReport,
  workspaceRoot: string
): InlineCopyReport {
  const { source } = report;
  if (
    source.kind !== INLINE_COPY_SOURCE_KINDS.FILE ||
    !path.isAbsolute(source.path) ||
    !isPathWithinDirectory(source.path, workspaceRoot)
  ) {
    return report;
  }
  const relative = path
    .relative(workspaceRoot, source.path)
    .split(path.sep)
    .join("/");
  return { ...report, source: { ...source, path: relative } };
}

/** What {@link InlineCopyService} needs from the host that owns the client views. */
export interface InlineCopyHost {
  /** The workspace root, which is also the state root of run storage; undefined before one is open. */
  workspaceRoot(): string | undefined;
  /** The address the client is viewing now (null: none, e.g. an unaddressed new workflow). */
  getViewAddress(clientId: string): WorkflowViewAddress | null;
  /**
   * The top-level parent's authored source file for the client's view, which
   * is the base run time resolves a `./` reference inside an inline
   * definition against (the descriptor's `originalFile`, or the run's recorded
   * launch context). Null for a dashboard-only parent.
   */
  getViewSourceDefinitionPath(clientId: string): Promise<string | null>;
  namedRoots(): readonly ResolverWorkspaceFolder[];
  trustedRoots(): readonly string[];
  /**
   * The parser `buildInlineCopy` reads a source file with. It must have no
   * feedback sink: a broken `originalFile` falls back to the head and should
   * not toast first.
   */
  createParser(): InlineCopyEnvironment["parser"];
}

/**
 * Answers `COPY_INLINE_DEFINITION`: builds the inline copy of a workflow or of
 * the step's workflow file for the parent a client is viewing. Read-only: it
 * writes nothing, so the parent's revision never moves. The webview puts the
 * definition into the step editor draft, so Save and undo are the normal
 * commit path.
 */
export class InlineCopyService {
  constructor(private readonly host: InlineCopyHost) {}

  async copy(
    clientId: string,
    request: CopyInlineDefinitionMessage
  ): Promise<InlineDefinitionCopiedMessage> {
    const reply = {
      type: MESSAGE_TYPES.INLINE_DEFINITION_COPIED,
      requestId: request.requestId,
      address: request.address,
    } as const;
    try {
      const refused = (
        code: (typeof INLINE_COPY_REFUSAL_CODES)[keyof typeof INLINE_COPY_REFUSAL_CODES],
        message: string
      ): InlineDefinitionCopiedMessage => ({
        ...reply,
        ok: false,
        code,
        message,
      });
      const workspaceRoot = this.host.workspaceRoot();
      // A stale message after Back, or another client's address, copies nothing.
      if (
        !workspaceRoot ||
        !sameViewAddress(this.host.getViewAddress(clientId), request.address)
      ) {
        return refused(
          INLINE_COPY_REFUSAL_CODES.REQUEST_REFUSED,
          "This workflow is no longer the one open here. Open it again, then copy."
        );
      }
      const baseAddress =
        request.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
          ? request.address.base
          : request.address;
      if (
        request.source.kind === INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE &&
        request.source.workflowKey === baseAddress.workflowKey
      ) {
        return refused(
          INLINE_COPY_REFUSAL_CODES.REQUEST_REFUSED,
          "A workflow cannot be copied into itself."
        );
      }

      const sourceDefinitionPath =
        await this.host.getViewSourceDefinitionPath(clientId);
      // The base a `./` reference in the copy will resolve from at run time.
      const targetBaseDir = sourceDefinitionPath
        ? path.dirname(sourceDefinitionPath)
        : null;
      const environment: InlineCopyEnvironment = {
        workspaceRoot,
        namedRoots: this.host.namedRoots(),
        trustedRoots: this.host.trustedRoots(),
        parser: this.host.createParser(),
      };

      let result: InlineCopyResult;
      if (request.source.kind === INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE) {
        result = await buildInlineCopy(
          { stateRoot: workspaceRoot, workflowKey: request.source.workflowKey },
          targetBaseDir,
          environment
        );
      } else {
        // The step's path resolves as its run does: against the parent's source file.
        const resolved = await new PromptFileResolver({
          workspaceRoot,
          namedRoots: environment.namedRoots,
          trustedRoots: environment.trustedRoots,
        }).resolvePath(request.source.path, sourceDefinitionPath ?? undefined);
        result =
          resolved.status === PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED &&
          resolved.path
            ? await buildInlineCopyFromFile(
                resolved.path,
                targetBaseDir,
                environment
              )
            : {
                ok: false,
                code: INLINE_COPY_REFUSAL_CODES.FILE_NOT_FOUND,
                message: `Workflow file "${request.source.path}" was not found.`,
              };
      }
      return result.ok
        ? {
            ...reply,
            ok: true,
            definition: result.definition,
            report: withDisplaySourcePath(result.report, workspaceRoot),
          }
        : { ...reply, ok: false, code: result.code, message: result.message };
    } catch (error) {
      return {
        ...reply,
        ok: false,
        code: INLINE_COPY_REFUSAL_CODES.REQUEST_REFUSED,
        message: getErrorMessage(error),
      };
    }
  }
}
