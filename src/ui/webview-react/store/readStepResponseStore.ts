/**
 * Whether the "Read step response" picker is open, and which steps it offers.
 * The options are captured when it opens, so the list does not shift under a
 * screen-reader user while they move through it.
 */
import { create } from "zustand";
import type { ReadableStepOption } from "@hooks/useOutputAnnouncer";

interface ReadStepResponseState {
  options: ReadableStepOption[] | null;
  open: (options: ReadableStepOption[]) => void;
  close: () => void;
}

export const useReadStepResponseStore = create<ReadStepResponseState>(
  (set) => ({
    options: null,
    open: (options) => set({ options }),
    close: () => set({ options: null }),
  })
);
