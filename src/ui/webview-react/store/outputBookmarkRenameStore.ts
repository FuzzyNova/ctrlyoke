import { create } from "zustand";

interface OutputBookmarkRenameState {
  /** The bookmark the rename dialog is editing; null while it is closed. */
  bookmarkId: string | null;
  open: (bookmarkId: string) => void;
  close: () => void;
}

/** One rename dialog serves every **Rename** entry for an output bookmark. */
export const useOutputBookmarkRenameStore = create<OutputBookmarkRenameState>(
  (set) => ({
    bookmarkId: null,
    open: (bookmarkId) => set({ bookmarkId }),
    close: () => set({ bookmarkId: null }),
  })
);
