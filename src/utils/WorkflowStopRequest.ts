import * as fs from "fs/promises";
import { writeFileAtomic } from "./AtomicFileUtils";
import * as WorkflowPaths from "./WorkflowPaths";
import type { WorkflowKey } from "../types/CtrlYokeTypes";
import type { ChildRunPath } from "../types/SubWorkflowTypes";
import { NODE_ERROR_CODES } from "../types/DashboardConstants";
import { hasErrnoCode } from "./ErrorUtils";
import { pollUntil } from "./RetryUtils";

export interface WorkflowStopRequest {
  ownerToken: string;
  requestId: string;
  requestedAt: number;
  /** Stop only this child (relative to the lock's run); absent stops the tree. */
  target?: ChildRunPath;
}

export async function writeWorkflowStopRequest(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  ownerToken: string,
  requestId: string,
  target?: ChildRunPath
): Promise<string> {
  const requestPath = WorkflowPaths.stopRequestPath(
    workspaceRoot,
    workflowKey,
    ownerToken
  );
  await fs.mkdir(WorkflowPaths.lineageDir(workspaceRoot, workflowKey), {
    recursive: true,
  });
  await writeFileAtomic(
    requestPath,
    JSON.stringify(
      {
        ownerToken,
        requestId,
        requestedAt: Date.now(),
        ...(target?.length ? { target } : {}),
      },
      null,
      2
    )
  );
  return requestPath;
}

function isChildRunPath(value: unknown): value is ChildRunPath {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof entry.segment === "string" &&
        Number.isSafeInteger(entry.attempt) &&
        entry.attempt > 0
    )
  );
}

export async function readWorkflowStopRequest(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  ownerToken: string
): Promise<WorkflowStopRequest | undefined> {
  const requestPath = WorkflowPaths.stopRequestPath(
    workspaceRoot,
    workflowKey,
    ownerToken
  );
  try {
    const request = JSON.parse(
      await fs.readFile(requestPath, "utf8")
    ) as Partial<WorkflowStopRequest>;
    if (
      request.ownerToken !== ownerToken ||
      typeof request.requestId !== "string" ||
      typeof request.requestedAt !== "number" ||
      (request.target !== undefined && !isChildRunPath(request.target))
    ) {
      return undefined;
    }
    return request as WorkflowStopRequest;
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return undefined;
    throw error;
  }
}

export async function deleteWorkflowStopRequest(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  ownerToken: string
): Promise<void> {
  const requestPath = WorkflowPaths.stopRequestPath(
    workspaceRoot,
    workflowKey,
    ownerToken
  );
  await fs.unlink(requestPath).catch((error: NodeJS.ErrnoException) => {
    if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
  });
}

/** Wait until the owning instance removes the request, or report a timeout. */
export async function waitForWorkflowStopRequestPickup(
  requestPath: string,
  timeoutMs: number,
  pollMs = 100
): Promise<boolean> {
  const pickedUp = await pollUntil(
    async () => {
      try {
        await fs.stat(requestPath);
        return false;
      } catch (error) {
        if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return true;
        throw error;
      }
    },
    { timeoutMs, intervalMs: pollMs }
  );
  return pickedUp === true;
}
