import React, { useEffect, useId, useRef, useState } from "react";
import { OUTPUT_BOOKMARK_LIMITS } from "@root/types/DashboardConstants";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import { useOutputBookmarkActions } from "@hooks/useOutputBookmarks";
import { useOutputBookmarkRenameStore } from "@store/outputBookmarkRenameStore";
import { useWorkflowStore } from "@store/workflowStore";
import { getOutputBookmarkName } from "@utils/outputBookmarkMenu";
import { Button, Modal } from "../shared";

const RenameForm: React.FC<{
  bookmark: OutputBookmark;
  onClose: () => void;
}> = ({ bookmark, onClose }) => {
  const { renameBookmark } = useOutputBookmarkActions();
  const [initialName] = useState(() => getOutputBookmarkName(bookmark));
  const [name, setName] = useState(initialName);
  const inputRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const inputId = useId();
  const trimmed = name.trim();

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Rename bookmark"
      size="sm"
      initialFocusRef={inputRef}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={!trimmed}>
            Save
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          if (!trimmed) return;
          if (trimmed !== initialName) renameBookmark(bookmark.id, trimmed);
          onClose();
        }}
      >
        <label htmlFor={inputId} className="text-xs font-semibold">
          Name
        </label>
        <input
          id={inputId}
          ref={inputRef}
          className="w-full min-w-0 px-2 py-1.5 rounded-sm bg-input-bg text-input-fg border border-input-border focus:outline-hidden focus:border-focus-border text-xs"
          value={name}
          maxLength={OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
        />
      </form>
    </Modal>
  );
};

/** Hosts the dialog; mount once. Opened through `useOutputBookmarkRenameStore`. */
export const RenameOutputBookmarkDialog: React.FC = () => {
  const bookmarkId = useOutputBookmarkRenameStore((s) => s.bookmarkId);
  const close = useOutputBookmarkRenameStore((s) => s.close);
  const bookmark = useWorkflowStore((s) =>
    s.outputBookmarksReadOnly
      ? undefined
      : s.outputBookmarks.find((candidate) => candidate.id === bookmarkId)
  );
  // Removed elsewhere, or another run was opened: forget the request too, so
  // the dialog cannot come back with the list.
  const isGone = bookmarkId !== null && !bookmark;
  useEffect(() => {
    if (isGone) close();
  }, [isGone, close]);
  if (!bookmark) return null;
  return <RenameForm key={bookmark.id} bookmark={bookmark} onClose={close} />;
};
