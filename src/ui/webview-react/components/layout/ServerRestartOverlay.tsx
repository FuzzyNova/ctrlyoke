import React from "react";
import { useSettingsStore } from "@store/settingsStore";
import { isStandalone } from "@hooks/useVsCodeApi";
import { SERVER_RESTART_OUTCOMES } from "@root/types/DashboardConstants";
import { resolveServerRestartOutcome } from "../settings/serverRestartPlan";

const WHERE_TO_LOOK =
  "Check the terminal running ctrlyoke server, or the Server tab on the computer running ctrlyoke.";

/**
 * Covers the browser dashboard while the server it is connected to restarts,
 * and says where to go when this page's own address stops working. The
 * page never navigates on its own: it can't check a new address first.
 */
export const ServerRestartOverlay: React.FC = () => {
  const restart = useSettingsStore((s) => s.serverRestart);
  const clientIsLocal = useSettingsStore((s) => s.clientIsLocal);
  if (!restart || !isStandalone) return null;
  const outcome = resolveServerRestartOutcome(
    restart,
    window.location,
    clientIsLocal
  );

  return (
    <div
      className="absolute inset-0 z-popover flex items-center justify-center"
      style={{
        pointerEvents: "all",
        backgroundColor:
          "color-mix(in srgb, var(--vscode-editor-background) 85%, transparent)",
      }}
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-3 max-w-sm text-center px-4 text-xs text-description-fg">
        {outcome.kind === SERVER_RESTART_OUTCOMES.RECONNECT && (
          <>
            <div className="w-6 h-6 border-2 border-description-fg border-t-transparent rounded-full animate-spin" />
            <span>
              {restart.updatingToVersion
                ? `Updating ctrlyoke to ${restart.updatingToVersion}. This page reloads when it’s back.`
                : "Restarting the server. This page reconnects when it’s back."}
            </span>
          </>
        )}
        {outcome.kind === SERVER_RESTART_OUTCOMES.MOVED && (
          <>
            <span className="text-sm font-medium text-foreground">
              The server restarted at a new address
            </span>
            <a
              href={outcome.url}
              className="font-mono text-link-fg hover:underline break-all"
            >
              {outcome.url.replace(/token=[^&]+/, "token=…")}
            </a>
            <span>
              Open it once the server is back. If it doesn&apos;t load, the
              server may be on a fallback port. {WHERE_TO_LOOK}
            </span>
          </>
        )}
        {outcome.kind === SERVER_RESTART_OUTCOMES.LOCKED_OUT && (
          <>
            <span className="text-sm font-medium text-foreground">
              The server now accepts only its own computer
            </span>
            <span>
              Open ctrlyoke on the computer running it to set the bind address
              back to all interfaces.
            </span>
          </>
        )}
        {outcome.kind === SERVER_RESTART_OUTCOMES.NEW_TOKEN && (
          <>
            <span className="text-sm font-medium text-foreground">
              The server restarted with a new access link
            </span>
            <span>{WHERE_TO_LOOK}</span>
          </>
        )}
      </div>
    </div>
  );
};
