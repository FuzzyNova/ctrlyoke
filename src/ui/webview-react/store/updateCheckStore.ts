import { create } from "zustand";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  UPDATE_CHECK_ACTIONS,
  type UpdateCheckAction,
} from "@root/types/UpdateCheckTypes";
import type { UpdateCheckStatusMessage } from "@root/types/WebviewMessageTypes";
import { sendMessage } from "@messaging/sendMessage";

/** What `ctrlyoke server` pushes about updates. */
export type UpdateCheckHostStatus = Omit<UpdateCheckStatusMessage, "type">;

interface UpdateCheckState {
  /**
   * `null` until the host sends one. Only `ctrlyoke server` does, so show no
   * update UI without it.
   */
  status: UpdateCheckHostStatus | null;
  /** The user closed or answered the question; don't ask again until reload. */
  questionDismissed: boolean;
  /** The user asked to turn automatic checks on, so show the question. */
  questionRequested: boolean;
  /** Why this browser's last manual check failed. */
  checkError: string | null;
  /** Why this browser's last answer couldn't be saved. */
  answerError: string | null;
  setStatus: (status: UpdateCheckHostStatus) => void;
  actionFailed: (action: UpdateCheckAction, error: string) => void;
  checkNow: () => void;
  requestQuestion: () => void;
  closeQuestion: () => void;
  /** Saves the answer to the question, or turns automatic checks off. */
  answer: (enabled: boolean) => void;
}

export const useUpdateCheckStore = create<UpdateCheckState>((set) => ({
  status: null,
  questionDismissed: false,
  questionRequested: false,
  checkError: null,
  answerError: null,
  setStatus: (status) =>
    set((state) => {
      const previous = state.status;
      // The setting changing means someone answered, here or elsewhere.
      const answered =
        status.automaticSetting === UPDATE_AUTOMATIC_SETTINGS.ON ||
        (previous !== null &&
          previous.automaticSetting !== status.automaticSetting);
      return {
        status,
        ...(answered ? { questionRequested: false, answerError: null } : {}),
        ...(previous?.lastCheckedAt !== status.lastCheckedAt
          ? { checkError: null }
          : {}),
      };
    }),
  actionFailed: (action, error) =>
    set(
      action === UPDATE_CHECK_ACTIONS.CHECK
        ? { checkError: error }
        : { answerError: error }
    ),
  checkNow: () => {
    set({ checkError: null });
    sendMessage(MESSAGE_TYPES.CHECK_FOR_UPDATES);
  },
  requestQuestion: () => set({ questionRequested: true }),
  closeQuestion: () =>
    set({ questionRequested: false, questionDismissed: true }),
  answer: (enabled) => {
    set({
      questionRequested: false,
      questionDismissed: true,
      answerError: null,
    });
    sendMessage(MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT, { enabled });
  },
}));

/** Whether there is a question to show, before asking if the screen is free. */
export function selectUpdateQuestionPending(state: UpdateCheckState): boolean {
  if (!state.status) return false;
  return (
    state.questionRequested ||
    (state.status.askConsent && !state.questionDismissed)
  );
}
