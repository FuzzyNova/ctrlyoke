import {
  buildDirectoryReference,
  buildFileReference,
} from "@root/utils/ContextReferenceBuilder";
import { WORKSPACE_ENTRY_KINDS } from "@root/types/DashboardConstants";
import type { WorkspaceEntry } from "@root/types/HostedWorkspaceViewerTypes";

/** The canonical reference used by both explorer actions and row dragging. */
export function workspaceEntryReference(entry: WorkspaceEntry): string {
  return entry.kind === WORKSPACE_ENTRY_KINDS.DIRECTORY
    ? buildDirectoryReference(entry.path)
    : buildFileReference(entry.path);
}
