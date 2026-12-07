import { useCallback, useEffect, useId, useMemo } from "react";
import { InlineCopyConfirmModal } from "@components/editor/InlineCopyConfirmModal";
import { useInlineCopyStore } from "@store/inlineCopyStore";
import { useUiStore } from "@store/uiStore";
import { sendMessage } from "@messaging/sendMessage";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";
import {
  insertStepAndWait,
  selectInsertedStep,
} from "@utils/insertStepAndWait";
import { requestFavoriteWorkflowReference } from "@utils/favoriteWorkflowReference";
import type { FavoriteWorkflowOption } from "@utils/addStepMenu";
import {
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  INLINE_COPY_TARGETS,
  INSERT_STEP_SOURCES,
  MESSAGE_TYPES,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import type { WorkflowKey } from "@root/types/CtrlYokeTypes";

/**
 * The Add step menu's **Favorite workflows**: the favorite lineages other than
 * the workflow on screen, and what choosing one does.
 *
 * - A favorite whose source file still exists is inserted as a file-reference
 *   sub-workflow step. The `workflow` path comes from the host, spelled as the
 *   step editor's file chooser spells it.
 * - A draft-only favorite (no file) is copied in as an inline definition
 *   through the existing inline copy request and confirmation; the confirmed
 *   copy is inserted at the menu's position.
 *
 * `favoriteModal` (the copy confirmation) must be rendered by the caller.
 */
export function useAddFavoriteWorkflow() {
  const owner = useId();
  const workflows = useUiStore((s) => s.recentWorkflows);
  const loaded = useUiStore((s) => s.recentWorkflowsLoaded);
  const displayed = useUiStore((s) => s.displayedViewAddress);
  const outcome = useInlineCopyStore((s) => s.outcome);
  const pending = useInlineCopyStore((s) => s.pending);

  // The list arrives with the workflow switcher; ask once if it has not.
  useEffect(() => {
    if (!loaded) sendMessage(MESSAGE_TYPES.GET_RECENT_WORKFLOWS);
  }, [loaded]);

  const targetKey = displayed?.workflowKey;
  const favorites = useMemo<FavoriteWorkflowOption[]>(() => {
    const seen = new Set<string>();
    return workflows.flatMap((workflow) => {
      const key = workflow.address.workflowKey;
      if (!workflow.isFavorite || key === targetKey || seen.has(key)) return [];
      seen.add(key);
      return [
        {
          workflowKey: key,
          name: workflow.workflowName || key,
          ...(workflow.originalFile
            ? { originalFile: workflow.originalFile }
            : {}),
        },
      ];
    });
  }, [workflows, targetKey]);

  // A copy answer for a workflow that is no longer on screen is dropped.
  useEffect(() => {
    const state = useInlineCopyStore.getState();
    const address = state.pending?.queue?.insert
      ? state.pending.address
      : state.outcome?.queue?.insert
        ? state.outcome.queue.address
        : null;
    if (address && !areWorkflowAddressesEqual(address, displayed)) {
      state.dismiss(INLINE_COPY_TARGETS.QUEUE);
    }
  }, [displayed, outcome, pending]);

  const addFavorite = useCallback(
    async (favorite: FavoriteWorkflowOption, afterIndex: number) => {
      if (favorite.originalFile) {
        const workflow = await requestFavoriteWorkflowReference(
          favorite.originalFile
        );
        if (!workflow) return;
        insertStepAndWait({
          afterIndex,
          step: { type: STEP_TYPES.WORKFLOW, workflow },
          source: INSERT_STEP_SOURCES.FAVORITE,
          onInserted: selectInsertedStep,
        });
        return;
      }
      const address = useUiStore.getState().displayedViewAddress;
      if (!address) return;
      useInlineCopyStore.getState().requestInsert(
        {
          kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
          workflowKey: favorite.workflowKey as WorkflowKey,
        },
        address,
        { afterIndex, stepName: favorite.name },
        owner
      );
    },
    [owner]
  );

  const favoriteModal =
    outcome?.queue?.owner === owner ? <InlineCopyConfirmModal queue /> : null;

  return { favorites, addFavorite, favoriteModal };
}
