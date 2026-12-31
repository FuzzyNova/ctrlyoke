import { create } from "zustand";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type { DashboardAboutInfo } from "@root/utils/CliAboutInfo";
import { sendMessage } from "@messaging/sendMessage";

interface AboutState {
  /** The host's last reply; kept so reopening the tab shows it at once. */
  info: DashboardAboutInfo | null;
  /** Whether the About tab is on screen. */
  isOpen: boolean;
  open: () => void;
  close: () => void;
  setInfo: (info: DashboardAboutInfo) => void;
  /**
   * Ask again while the tab is open. A request sent while the socket was down
   * is dropped, and a restarted host may be a different version.
   */
  refreshIfOpen: () => void;
}

export const useAboutStore = create<AboutState>((set, get) => ({
  info: null,
  isOpen: false,
  open: () => {
    set({ isOpen: true });
    sendMessage(MESSAGE_TYPES.REQUEST_ABOUT_INFO);
  },
  close: () => set({ isOpen: false }),
  setInfo: (info) => set({ info }),
  refreshIfOpen: () => {
    if (get().isOpen) sendMessage(MESSAGE_TYPES.REQUEST_ABOUT_INFO);
  },
}));
