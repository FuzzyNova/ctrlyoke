import type { WorkflowStepEntry } from "@components/output/UndoChangesDialog";
import type {
  UndoExecutionTarget,
  WorkspaceSnapshot,
} from "@root/types/OutputHistoryTypes";
import {
  hydrateSnapshot,
  type useWorkspaceSnapshotContent,
} from "@hooks/useWorkspaceSnapshotContent";
import type { ChangesRunAddress } from "./childRunChanges";
import { resolveSnapshotFileMatch } from "./promptUndo";

/**
 * Fill each step entry's undo candidates with the file bodies the host holds
 * on demand (snapshot content is stripped from a delivered history), so a
 * dialog opens with real restore instructions and diffs. `getSnapshot` and
 * `getWorkspaceRoot` say where an entry's indexed snapshot and its working
 * directory come from, which differs between the displayed run and a child
 * attempt's history.
 */
export function hydrateWorkflowStepEntries(input: {
  entries: WorkflowStepEntry[];
  address: ChangesRunAddress;
  requestContent: ReturnType<typeof useWorkspaceSnapshotContent>;
  getSnapshot: (entry: WorkflowStepEntry) => WorkspaceSnapshot | undefined;
  getWorkspaceRoot: (target: UndoExecutionTarget) => string | undefined;
}): Promise<WorkflowStepEntry[]> {
  const { entries, address, requestContent, getSnapshot, getWorkspaceRoot } =
    input;
  return Promise.all(
    entries.map(async (entry) => {
      const outputTarget = entry.target;
      const indexedSnapshot = getSnapshot(entry);
      const workspaceRoot = getWorkspaceRoot(outputTarget);
      const hydratedSnapshot = await hydrateSnapshot(
        requestContent,
        address,
        outputTarget,
        indexedSnapshot
      );
      if (!hydratedSnapshot) return entry;
      const candidates = await Promise.all(
        (entry.undoCandidates ?? []).map(async (candidate) => {
          const sourceChange = indexedSnapshot
            ? resolveSnapshotFileMatch(
                indexedSnapshot.changedFiles,
                candidate.path,
                workspaceRoot
              )
            : undefined;
          if (!sourceChange?.contentAvailableOnDemand) return candidate;
          const change = resolveSnapshotFileMatch(
            hydratedSnapshot.changedFiles,
            sourceChange.path,
            workspaceRoot
          );
          if (!change) return candidate;
          return {
            ...candidate,
            ...(change.contentToRestore !== undefined
              ? {
                  instruction: {
                    path: change.path,
                    action: "restore-content" as const,
                    contentToRestore: change.contentToRestore,
                  },
                }
              : {}),
            ...(change.beforeContent !== undefined
              ? { oldContent: change.beforeContent }
              : {}),
          };
        })
      );
      return { ...entry, undoCandidates: candidates };
    })
  );
}
