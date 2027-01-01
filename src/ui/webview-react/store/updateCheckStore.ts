import { create } from "zustand";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  UPDATE_CHECK_ACTIONS,
  type UpdateCheckAction,
} from "@root/types/UpdateCheckTypes";
import type { UpdateCheckStatusMessage } from "@root/types/WebviewMessageTypes";
import type {
  ServerUpdateOperation,
  ServerUpdatePreflight,
  ServerUpdateState,
} from "@root/types/ServerUpdateTypes";
import { sendMessage } from "@messaging/sendMessage";

/** What `ctrlyoke server` pushes about updates. */
export type UpdateCheckHostStatus = Omit<UpdateCheckStatusMessage, "type">;

/** What the host answers when the update dialog asks. */
export type ServerUpdateDetails = ServerUpdatePreflight & {
  canRestart: boolean;
  runningWorkflows: number;
  openTerminals: number;
};

interface UpdateCheckState {
  serverUpdateState: ServerUpdateState | null;
  serverUpdateDetails: ServerUpdateDetails | null;
  serverUpdateDetailsPending: boolean;
  serverUpdateRequestId: string | null;
  /** This browser asked to start, and the host hasn't said anything yet. */
  serverUpdateStarting: ServerUpdateOperation | null;
  dialogOpen: boolean;
  openDialog: () => void;
  closeDialog: () => void;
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
  setServerUpdateState: (state: ServerUpdateState) => void;
  setServerUpdateDetails: (
    requestId: string,
    details: ServerUpdateDetails
  ) => void;
  clearServerUpdateRequest: () => void;
  requestServerUpdateDetails: () => void;
  /** Asks for the counts again, keeping what is shown meanwhile. */
  refreshServerUpdateDetails: () => void;
  startServerUpdate: (
    operation: ServerUpdateOperation,
    whenIdle: boolean
  ) => void;
  cancelServerUpdateWait: () => void;
  dismissServerUpdateFailure: () => void;
  actionFailed: (action: UpdateCheckAction, error: string) => void;
  checkNow: () => void;
  requestQuestion: () => void;
  closeQuestion: () => void;
  /** Saves the answer to the question, or turns automatic checks off. */
  answer: (enabled: boolean) => void;
}

export const useUpdateCheckStore = create<UpdateCheckState>((set, get) => ({
  serverUpdateState: null,
  serverUpdateDetails: null,
  serverUpdateDetailsPending: false,
  serverUpdateRequestId: null,
  serverUpdateStarting: null,
  dialogOpen: false,
  openDialog: () => set({ dialogOpen: true }),
  closeDialog: () => set({ dialogOpen: false }),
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
  setServerUpdateState: (serverUpdateState) =>
    set({ serverUpdateState, serverUpdateStarting: null }),
  setServerUpdateDetails: (requestId, details) =>
    set((state) =>
      state.serverUpdateRequestId === requestId
        ? {
            serverUpdateDetails: details,
            serverUpdateDetailsPending: false,
            serverUpdateRequestId: null,
          }
        : {}
    ),
  clearServerUpdateRequest: () =>
    set({
      serverUpdateDetailsPending: false,
      serverUpdateRequestId: null,
      serverUpdateStarting: null,
    }),
  requestServerUpdateDetails: () => {
    const requestId = globalThis.crypto.randomUUID();
    set({
      serverUpdateDetails: null,
      serverUpdateDetailsPending: true,
      serverUpdateRequestId: requestId,
    });
    sendMessage(MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS, { requestId });
  },
  refreshServerUpdateDetails: () => {
    if (get().serverUpdateDetailsPending) return;
    const requestId = globalThis.crypto.randomUUID();
    set({
      serverUpdateDetailsPending: true,
      serverUpdateRequestId: requestId,
    });
    sendMessage(MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS, {
      requestId,
      reusePreflight: true,
    });
  },
  startServerUpdate: (operation, whenIdle) => {
    // A second click before the host answers starts nothing.
    if (get().serverUpdateStarting) return;
    set({ serverUpdateStarting: operation });
    sendMessage(MESSAGE_TYPES.START_SERVER_UPDATE, { operation, whenIdle });
  },
  cancelServerUpdateWait: () =>
    sendMessage(MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT),
  dismissServerUpdateFailure: () =>
    sendMessage(MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE),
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
