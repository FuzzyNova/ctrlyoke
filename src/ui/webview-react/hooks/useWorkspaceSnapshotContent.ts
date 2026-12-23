import { useCallback } from "react";
import { generateId } from "@utils/string";
import {
  MESSAGE_TYPES,
  type RequestWorkspaceSnapshotContentMessage,
  type WorkspaceSnapshotContentMessage,
} from "@/types/messages";
import type { RunAddress } from "@root/types/SubWorkflowTypes";
import type { OutputExecutionTarget } from "@root/types/OutputHistoryTypes";
import type { WorkspaceSnapshot } from "@root/types/OutputHistoryTypes";
import { getVsCodeApi } from "./useVsCodeApi";
import { USER_FEEDBACK_SEVERITY } from "@root/types/DashboardConstants";
import { notifyUser } from "@utils/notifyUser";

const SNAPSHOT_CONTENT_RESPONSE_TIMEOUT_MS = 120_000;
/** Failures this close together share one cause, so they share one toast. */
const SNAPSHOT_CONTENT_FAILURE_COALESCE_MS = 5_000;
const SNAPSHOT_CONTENT_FAILURE_MESSAGE =
  "Couldn't load the file snapshot — check the connection and try again.";

type SnapshotContent = Pick<
  WorkspaceSnapshotContentMessage,
  "beforeContent" | "contentToRestore" | "contentCaptureSkipped"
>;

/** Request/reply cache shared by snapshot consumers in this webview. */
export class WorkspaceSnapshotContentClient {
  private readonly cache = new Map<string, SnapshotContent>();
  private readonly pending = new Map<
    string,
    { response: Promise<SnapshotContent>; send: () => void }
  >();
  private nextRequestId = 0;

  constructor(
    private readonly send: (
      message: RequestWorkspaceSnapshotContentMessage
    ) => void,
    private readonly makeRequestId: () => string = () =>
      `snapshot-content-${++this.nextRequestId}-${generateId()}`,
    private readonly responseTimeoutMs = SNAPSHOT_CONTENT_RESPONSE_TIMEOUT_MS
  ) {}

  request(
    address: RunAddress,
    target: OutputExecutionTarget,
    path: string
  ): Promise<SnapshotContent> {
    const key = JSON.stringify([
      address.workflowKey,
      address.runRef,
      address.child ?? null,
      target,
      path,
    ]);
    if (this.cache.has(key)) return Promise.resolve(this.cache.get(key)!);
    const existing = this.pending.get(key);
    if (existing) return existing.response;

    const requestId = this.makeRequestId();
    let startRequest: () => void = () => undefined;
    const response = new Promise<SnapshotContent>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        window.removeEventListener("message", listener);
        if (timeout !== undefined) clearTimeout(timeout);
        if (this.pending.get(key)?.response === response) {
          this.pending.delete(key);
        }
      };
      const fail = (error: Error) => {
        cleanup();
        reject(error);
      };
      const listener = (event: MessageEvent) => {
        const message = event.data as Partial<WorkspaceSnapshotContentMessage>;
        if (
          message?.type !== MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT ||
          message.requestId !== requestId
        ) {
          return;
        }
        const content: SnapshotContent = {
          ...(message.beforeContent !== undefined
            ? { beforeContent: message.beforeContent }
            : {}),
          ...(message.contentToRestore !== undefined
            ? { contentToRestore: message.contentToRestore }
            : {}),
          ...(message.contentCaptureSkipped !== undefined
            ? { contentCaptureSkipped: message.contentCaptureSkipped }
            : {}),
        };
        if (
          content.beforeContent === undefined &&
          content.contentToRestore === undefined &&
          content.contentCaptureSkipped !== true
        ) {
          cleanup();
          this.cache.set(key, content);
          resolve(content);
          return;
        }
        cleanup();
        this.cache.set(key, content);
        resolve(content);
      };
      window.addEventListener("message", listener);
      const request = {
        type: MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
        requestId,
        address,
        target,
        path,
      };
      startRequest = () => {
        if (timeout !== undefined) clearTimeout(timeout);
        timeout = setTimeout(
          () => fail(new Error("Snapshot content request timed out.")),
          this.responseTimeoutMs
        );
        try {
          this.send(request);
        } catch (error) {
          fail(
            error instanceof Error
              ? error
              : new Error("Could not send snapshot content request.")
          );
        }
      };
    });
    this.pending.set(key, { response, send: startRequest });
    startRequest();
    return response;
  }

  /**
   * Send every unanswered request again, each with a fresh timeout. The request
   * ID is unchanged, so whichever reply arrives first settles it.
   */
  resendPending(): void {
    for (const { send } of [...this.pending.values()]) send();
  }
}

let lastFailureReportedAt: number | undefined;

/**
 * Shared failure feedback for every surface that hydrates on-demand content.
 * Each expanded diff row reports its own failure, so one lost connection would
 * otherwise show a toast per row.
 */
export function reportWorkspaceSnapshotContentFailure(): void {
  const now = Date.now();
  if (
    lastFailureReportedAt !== undefined &&
    now - lastFailureReportedAt < SNAPSHOT_CONTENT_FAILURE_COALESCE_MS
  ) {
    return;
  }
  lastFailureReportedAt = now;
  notifyUser(SNAPSHOT_CONTENT_FAILURE_MESSAGE, USER_FEEDBACK_SEVERITY.ERROR);
}

const snapshotContentClient = new WorkspaceSnapshotContentClient((message) =>
  getVsCodeApi().postMessage(message)
);

/**
 * Recover requests lost with a dropped connection. Call only once the host has
 * replayed this client's view: it resolves a child run's request from that view.
 */
export function resendPendingSnapshotContentRequests(): void {
  snapshotContentClient.resendPending();
}

export function useWorkspaceSnapshotContent(): (
  address: RunAddress,
  target: OutputExecutionTarget,
  path: string
) => Promise<SnapshotContent> {
  return useCallback(
    (address, target, path) =>
      snapshotContentClient.request(address, target, path),
    []
  );
}

/** Fill every on-demand file body before a snapshot is used to build undo UI. */
export async function hydrateSnapshot(
  requestContent: ReturnType<typeof useWorkspaceSnapshotContent>,
  address: RunAddress,
  target: OutputExecutionTarget,
  snapshot: WorkspaceSnapshot | undefined
): Promise<WorkspaceSnapshot | undefined> {
  if (!snapshot) return undefined;
  const changedFiles = await Promise.all(
    snapshot.changedFiles.map(async (change) => {
      if (!change.contentAvailableOnDemand) return change;
      const content = await requestContent(address, target, change.path);
      return { ...change, ...content, contentAvailableOnDemand: undefined };
    })
  );
  return { ...snapshot, changedFiles };
}
