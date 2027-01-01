/** Reads and changes the output bookmarks of a run or child run, by address. */
import * as fs from "fs/promises";
import { MESSAGE_TYPES } from "../../types/DashboardConstants";
import type {
  OutputBookmark,
  OutputBookmarkList,
} from "../../types/OutputBookmarkTypes";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import type { OutputBookmarkRequestMessage } from "../../types/WebviewMessageTypes";
import { hasErrnoCode } from "../../utils/ErrorUtils";
import {
  OUTPUT_BOOKMARKS_READ_STATUS,
  readOutputBookmarksFile,
} from "../../utils/OutputBookmarksFile";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { OutputBookmarkStore } from "./OutputBookmarkStore";

/** Never throws: a file that cannot be read means no bookmarks. */
export async function readRunOutputBookmarks(
  stateRoot: string,
  run: RunAddress
): Promise<OutputBookmarkList> {
  const result = await readOutputBookmarksFile(
    WorkflowPaths.runAddressBookmarksPath(stateRoot, run)
  );
  return {
    bookmarks:
      result.status === OUTPUT_BOOKMARKS_READ_STATUS.OK
        ? result.file.bookmarks
        : [],
    ...(result.status === OUTPUT_BOOKMARKS_READ_STATUS.NEWER
      ? { bookmarksReadOnly: true }
      : {}),
  };
}

/** Bookmarks point into a run's timeline, so the run exists when that does. */
async function runExists(stateRoot: string, run: RunAddress): Promise<boolean> {
  try {
    await fs.stat(WorkflowPaths.runAddressManifestPath(stateRoot, run));
    return true;
  } catch (error) {
    if (hasErrnoCode(error, "ENOENT")) return false;
    throw error;
  }
}

/**
 * Apply one change to the run's file and return the new list. Undefined, with
 * nothing written, when the run does not exist. Throws when the write fails.
 */
export async function changeRunOutputBookmarks(
  stateRoot: string,
  request: OutputBookmarkRequestMessage
): Promise<OutputBookmark[] | undefined> {
  if (!(await runExists(stateRoot, request.run))) return undefined;
  const store = new OutputBookmarkStore(
    WorkflowPaths.runAddressBookmarksPath(stateRoot, request.run)
  );
  switch (request.type) {
    case MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK:
      return store.add({
        anchor: request.anchor,
        name: request.name,
        color: request.color,
      });
    case MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK:
      return store.update(request.id, {
        name: request.name,
        color: request.color,
      });
    case MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK:
      return store.remove(request.id);
  }
}
