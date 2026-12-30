import React from "react";
import ReactDOM from "react-dom/client";
import BootstrapApp from "./BootstrapApp";
import { ErrorBoundary } from "./components/shared/ErrorBoundary";
import { WebviewLog } from "@utils/logger";
import { watchStoreWrites } from "@utils/storeWriteWatch";
import { useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { usePromptHistoryStore } from "@store/promptHistoryStore";
import { installPerformanceProfiler } from "@utils/performanceProfiler";
import { installStatusBarOverlap } from "@utils/statusBarOverlap";
import "./styles/globals.css";
import { getErrorMessage } from "@root/utils/ErrorUtils";
import {
  installLicenseGateTransport,
  readLicenseGateBootstrap,
} from "@messaging/licenseGateTransport";

const root = document.getElementById("root");
// The license activation page has no standalone shim: its transport must
// exist before anything resolves the VS Code API.
const licenseGate = readLicenseGateBootstrap();
if (licenseGate) installLicenseGateTransport(licenseGate);
window.__ctrlyokeReactMounted = true;
installPerformanceProfiler();
installStatusBarOverlap();
// Diagnostic: logs writes to these frequently-over-subscribed stores and
// escalates to WARN on a burst (see storeWriteWatch.ts). Caught a real
// production incident — an unthrottled external-run broadcast spamming
// uiStore.loadedWorkflows/recentWorkflows caused a footer re-render storm
// bad enough to intermittently break click hit-testing (fixed in
// ExternalRunWatchSession; see orchestration.instructions.md). Kept as
// permanent early-warning tooling for the next chatty-store regression.
watchStoreWrites(useEditorStore, "editorStore");
watchStoreWrites(useSettingsStore, "settingsStore");
watchStoreWrites(useUiStore, "uiStore");
if (!root) {
  WebviewLog.error("[main] root element not found");
} else {
  const start = async () => {
    try {
      await useUiStore.persist.rehydrate();
      await useWorkspaceViewerStore.persist.rehydrate();
      await usePromptHistoryStore.persist.rehydrate();
      ReactDOM.createRoot(root).render(
        <React.StrictMode>
          <ErrorBoundary>
            <BootstrapApp />
          </ErrorBoundary>
        </React.StrictMode>
      );
    } catch (error) {
      WebviewLog.error(`[main] bootstrap failed: ${getErrorMessage(error)}`);
      throw error;
    }
  };

  void start();
}
