import { useSyncExternalStore } from "react";
import {
  HOSTED_TRANSPORT_STATE_EVENT,
  HOSTED_TRANSPORT_STATES,
  type HostedTransportState,
} from "@root/types/DashboardConstants";

declare global {
  interface Window {
    /** Set by `standalone-shim.js`; absent in the VS Code panel. */
    __ctrlyokeTransportState?: HostedTransportState;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(HOSTED_TRANSPORT_STATE_EVENT, onChange);
  return () =>
    window.removeEventListener(HOSTED_TRANSPORT_STATE_EVENT, onChange);
}

/** The hosted browser's socket state. The VS Code panel is always connected. */
export function useHostedTransportState(): HostedTransportState {
  return useSyncExternalStore(
    subscribe,
    () => window.__ctrlyokeTransportState ?? HOSTED_TRANSPORT_STATES.CONNECTED
  );
}
