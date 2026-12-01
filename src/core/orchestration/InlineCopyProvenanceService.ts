import * as fs from "fs";
import type {
  InlineCopyProvenance,
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  MESSAGE_TYPES,
  PROMPT_FILE_RESOLUTION_STATUSES,
} from "../../types/DashboardConstants";
import type {
  InlineCopyProvenanceChange,
  InlineCopySourceLoadedMessage,
  InlineWrapperTarget,
  LoadInlineCopySourceMessage,
} from "../../types/WebviewMessageTypes";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { Log } from "../../utils/Log";
import { sameViewAddress } from "../../utils/WorkflowViewAddress";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { PromptFileResolver } from "../PromptFileResolver";
import type { WorkflowLineageRepository } from "./WorkflowLineageRepository";

/** One wrapper step of a lineage's definition, as the provenance record names it. */
export interface InlineWrapperIdentity {
  /** The lineage whose descriptor holds the record. */
  workflowKey: WorkflowKey;
  /** The wrapper's `inlinePathKey` (I10). */
  pathKey: string;
  /** The step is a workflow step with an inline definition. */
  isInline: boolean;
}

/** What {@link InlineCopyProvenanceService} needs from the host that owns the client views. */
export interface InlineCopyProvenanceHost {
  /** The workspace root, which is also the state root of run storage; undefined before one is open. */
  workspaceRoot(): string | undefined;
  getViewAddress(clientId: string): WorkflowViewAddress | null;
  /** The top-level parent's authored source file, the base a file source's path resolves from. */
  getViewSourceDefinitionPath(clientId: string): Promise<string | null>;
  namedRoots(): readonly ResolverWorkspaceFolder[];
  trustedRoots(): readonly string[];
  /**
   * The wrapper `target` names in the definition `address` shows, read as it
   * stands now (after a commit). Undefined when it cannot be named: an
   * unaddressed workflow, a stack that moved, no carried `stepId`.
   */
  resolveWrapper(
    clientId: string,
    address: WorkflowViewAddress,
    target: InlineWrapperTarget
  ): Promise<InlineWrapperIdentity | undefined>;
  /** The queue `address` shows now. Undefined when it cannot be read for this address. */
  snapshotQueue(
    clientId: string,
    address: WorkflowViewAddress
  ): Promise<QueueSnapshot | undefined>;
  /**
   * The wrapper that is new since `known` was taken: the one queue step the
   * write added to the queue `address` shows. Undefined unless exactly one
   * was added.
   */
  resolveNewWrapper(
    clientId: string,
    address: WorkflowViewAddress,
    known: QueueSnapshot
  ): Promise<InlineWrapperIdentity | undefined>;
}

/**
 * A queue as it stood before a step was added, for finding the added step
 * afterwards. A lineage queue's steps carry stable `stepId`s; an inline
 * projection's are re-keyed by position after every commit, so only the
 * content and order of its steps can tell where one was inserted.
 */
export interface QueueSnapshot {
  readonly stepIds: ReadonlySet<string>;
  /** Each step's authored content (no `_runtime`), in queue order. */
  readonly stepContents: readonly string[];
}

/**
 * Keeps and serves the copy source of a copied inline workflow (I6) in its
 * parent lineage's descriptor. The source is never part of the authored
 * definition; it follows the wrapper's inline path across runs of the lineage.
 */
export class InlineCopyProvenanceService {
  constructor(
    private readonly host: InlineCopyProvenanceHost,
    private readonly repository: Pick<
      WorkflowLineageRepository,
      "tryReadDescriptor" | "setInlineCopySource"
    >
  ) {}

  /**
   * Apply what a committed step save said about its copy source. Called only
   * after the save succeeded, and never throws: the definition is already
   * written, so a failure to record only costs the Refresh affordance. No
   * `change` leaves the record alone (edits inside the projection).
   */
  async applySaved(
    clientId: string,
    address: WorkflowViewAddress | null,
    target: InlineWrapperTarget,
    change: InlineCopyProvenanceChange | undefined
  ): Promise<void> {
    const workspaceRoot = this.host.workspaceRoot();
    if (!change || !address || !workspaceRoot) return;
    try {
      const wrapper = await this.host.resolveWrapper(clientId, address, target);
      if (!wrapper) return;
      const provenance =
        change.action === INLINE_COPY_PROVENANCE_ACTIONS.RECORD &&
        wrapper.isInline
          ? change.source
          : undefined;
      await this.repository.setInlineCopySource(
        workspaceRoot,
        wrapper.workflowKey,
        wrapper.pathKey,
        provenance
      );
    } catch (error) {
      Log.warn(
        `[InlineCopyProvenance] could not update the copy source: ${getErrorMessage(error)}`
      );
    }
  }

  /**
   * Run `write`, a step append or insert, and record the copy source the new
   * step carried under the `stepId` it was given. The step has no key until
   * the write assigns one, so the queue's ids are taken before and compared
   * after. Only `record` matters (a new step has no earlier record to clear).
   * Recording happens after `write` resolves, so a write that throws, or one
   * that adds nothing, records nothing; it never throws itself. A run that
   * starts in the same call may have left the address with no queue to read,
   * in which case nothing is recorded.
   */
  async recordNewStep<T>(
    clientId: string,
    address: WorkflowViewAddress | null,
    change: InlineCopyProvenanceChange | undefined,
    write: () => Promise<T>
  ): Promise<T> {
    const workspaceRoot = this.host.workspaceRoot();
    if (
      change?.action !== INLINE_COPY_PROVENANCE_ACTIONS.RECORD ||
      !address ||
      !workspaceRoot
    ) {
      return write();
    }
    let known: QueueSnapshot | undefined;
    try {
      known = await this.host.snapshotQueue(clientId, address);
    } catch (error) {
      Log.debug(
        `[InlineCopyProvenance] could not read the queue before an append: ${getErrorMessage(error)}`
      );
    }
    const result = await write();
    if (!known) return result;
    try {
      const wrapper = await this.host.resolveNewWrapper(
        clientId,
        address,
        known
      );
      if (wrapper?.isInline) {
        await this.repository.setInlineCopySource(
          workspaceRoot,
          wrapper.workflowKey,
          wrapper.pathKey,
          change.source
        );
      }
    } catch (error) {
      Log.warn(
        `[InlineCopyProvenance] could not record the copy source of a new step: ${getErrorMessage(error)}`
      );
    }
    return result;
  }

  /** The recorded source of the wrapper `request` names, for the client's current view. */
  async load(
    clientId: string,
    request: LoadInlineCopySourceMessage
  ): Promise<InlineCopySourceLoadedMessage> {
    const reply: InlineCopySourceLoadedMessage = {
      type: MESSAGE_TYPES.INLINE_COPY_SOURCE_LOADED,
      requestId: request.requestId,
      address: request.address,
      target: request.target,
    };
    const workspaceRoot = this.host.workspaceRoot();
    if (
      !workspaceRoot ||
      !sameViewAddress(this.host.getViewAddress(clientId), request.address)
    ) {
      return reply;
    }
    try {
      const wrapper = await this.host.resolveWrapper(
        clientId,
        request.address,
        request.target
      );
      if (!wrapper?.isInline) return reply;
      const descriptor = await this.repository.tryReadDescriptor(
        workspaceRoot,
        wrapper.workflowKey
      );
      const recorded = Object.prototype.hasOwnProperty.call(
        descriptor?.inlineCopySources ?? {},
        wrapper.pathKey
      )
        ? descriptor?.inlineCopySources?.[wrapper.pathKey]
        : undefined;
      if (!recorded) return reply;
      return {
        ...reply,
        source: await this.describeSource(clientId, workspaceRoot, recorded),
      };
    } catch (error) {
      Log.debug(
        `[InlineCopyProvenance] no copy source for ${request.requestId}: ${getErrorMessage(error)}`
      );
      return reply;
    }
  }

  private async describeSource(
    clientId: string,
    workspaceRoot: string,
    provenance: InlineCopyProvenance
  ): Promise<NonNullable<InlineCopySourceLoadedMessage["source"]>> {
    if (provenance.kind === INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE) {
      // A lineage moved to Recently deleted has no descriptor in run storage.
      const descriptor = await this.repository.tryReadDescriptor(
        workspaceRoot,
        provenance.workflowKey
      );
      const exists = descriptor?.workflowKey === provenance.workflowKey;
      return {
        provenance,
        exists,
        label: exists
          ? descriptor.workflowName
          : WorkflowPaths.workflowNameFromKey(provenance.workflowKey),
      };
    }
    return {
      provenance,
      exists: await this.fileExists(clientId, workspaceRoot, provenance.path),
      label: provenance.path,
    };
  }

  /** The step's path resolves as a run does: against the parent's source file. */
  private async fileExists(
    clientId: string,
    workspaceRoot: string,
    filePath: string
  ): Promise<boolean> {
    const sourceDefinitionPath =
      await this.host.getViewSourceDefinitionPath(clientId);
    const resolved = await new PromptFileResolver({
      workspaceRoot,
      namedRoots: this.host.namedRoots(),
      trustedRoots: this.host.trustedRoots(),
    }).resolvePath(filePath, sourceDefinitionPath ?? undefined);
    if (
      resolved.status !== PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED ||
      !resolved.path
    ) {
      return false;
    }
    try {
      return (await fs.promises.stat(resolved.path)).isFile();
    } catch {
      return false;
    }
  }
}
