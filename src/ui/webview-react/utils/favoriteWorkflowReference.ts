import { sendMessage } from "@messaging/sendMessage";
import { MESSAGE_TYPES } from "../types/messages";

/** Marks a `targetKey` as a favorite lookup rather than an editor target. */
const FAVORITE_REFERENCE_PREFIX = "favorite-workflow:";
const FAVORITE_REFERENCE_TIMEOUT_MS = 10_000;

const pending = new Map<
  string,
  {
    resolve: (path: string | undefined) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
let sequence = 0;

/**
 * The `workflow` reference a sub-workflow step stores for `filePath`, asked of
 * the host exactly as the step editor's file chooser asks
 * (`NORMALIZE_SUB_WORKFLOW_STEP_FILE`): the host builds the workspace-relative
 * spelling and refuses a file the launch would refuse (reporting why). The
 * answer is `undefined` on a refusal or a timeout, so nothing is inserted.
 */
export function requestFavoriteWorkflowReference(
  filePath: string
): Promise<string | undefined> {
  const targetKey = `${FAVORITE_REFERENCE_PREFIX}${++sequence}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(targetKey);
      resolve(undefined);
    }, FAVORITE_REFERENCE_TIMEOUT_MS);
    pending.set(targetKey, { resolve, timer });
    sendMessage(MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE, {
      filePath,
      targetKey,
    });
  });
}

/**
 * Settles the request a `SUB_WORKFLOW_STEP_FILE_SELECTED` reply answers.
 * Returns true when the reply was a favorite lookup's (so the editor's own
 * handler must not also act on it).
 */
export function resolveFavoriteWorkflowReference(
  targetKey: string | undefined,
  path: string
): boolean {
  if (!targetKey?.startsWith(FAVORITE_REFERENCE_PREFIX)) return false;
  const entry = pending.get(targetKey);
  if (entry) {
    clearTimeout(entry.timer);
    pending.delete(targetKey);
    entry.resolve(path);
  }
  return true;
}
