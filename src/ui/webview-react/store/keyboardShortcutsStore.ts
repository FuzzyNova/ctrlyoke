/** Whether the "Keyboard shortcuts" dialog is open. */
import { create } from "zustand";

interface KeyboardShortcutsState {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

export const useKeyboardShortcutsStore = create<KeyboardShortcutsState>(
  (set) => ({
    isOpen: false,
    open: () => set({ isOpen: true }),
    close: () => set({ isOpen: false }),
  })
);
