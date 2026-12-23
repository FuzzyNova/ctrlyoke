import { MESSAGE_TYPES } from "@/types/messages";

interface VsCodeLike {
  postMessage(message: unknown): void;
}

interface PendingRequest {
  requestId: string;
  granted: Promise<boolean>;
  send(): void;
}

const pendingByPath = new Map<string, PendingRequest>();

/**
 * Ask the host to offer access to an external file the viewer was refused, and
 * resolve with whether to load it again. The person answers in their own time,
 * so there is no timeout. A path already being asked about shares that answer.
 */
export function requestExternalFileAccess(
  vscode: VsCodeLike,
  path: string
): Promise<boolean> {
  const existing = pendingByPath.get(path);
  if (existing) return existing.granted;

  const requestId = crypto.randomUUID();
  const send = () =>
    vscode.postMessage({
      type: MESSAGE_TYPES.REQUEST_EXTERNAL_FILE_ACCESS,
      requestId,
      path,
    });
  const granted = new Promise<boolean>((resolve) => {
    const handleResult = (event: MessageEvent) => {
      const message = event.data;
      if (
        message?.type !== MESSAGE_TYPES.EXTERNAL_FILE_ACCESS_RESULT ||
        message.requestId !== requestId
      ) {
        return;
      }
      window.removeEventListener("message", handleResult);
      pendingByPath.delete(path);
      resolve(message.granted === true);
    };
    window.addEventListener("message", handleResult);
  });
  pendingByPath.set(path, { requestId, granted, send });
  send();
  return granted;
}

/**
 * Send unanswered requests again after a reconnect. The socket drops messages
 * while it is down (such as the one a reloaded page sends before it opens), and
 * a disconnect dismisses the host's dialog.
 */
export function resendPendingExternalFileAccessRequests(): void {
  for (const request of pendingByPath.values()) request.send();
}
