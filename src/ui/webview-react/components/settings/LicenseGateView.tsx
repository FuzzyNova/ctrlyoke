import { useSyncExternalStore } from "react";
import { LICENSE_UI } from "@root/types/DashboardConstants";
import {
  getLicenseGateConnection,
  subscribeLicenseGateConnection,
} from "@messaging/licenseGateTransport";
import { LicenseSection } from "./LicenseSection";

/**
 * The license activation page (LICENSE 2.5 §1, "License Activation Page"):
 * what a remote browser without Pro or an active trial gets in place of the
 * dashboard. It shows license status, takes a license, manages activated
 * machines and links to pricing. It shows nothing from the workspace.
 */
export default function LicenseGateView() {
  const { connected, acceptsCredentials } = useSyncExternalStore(
    subscribeLicenseGateConnection,
    getLicenseGateConnection
  );
  const logoUrl = document.body.getAttribute("data-logo-uri") ?? "";

  return (
    <main className="flex min-h-dvh w-full justify-center overflow-y-auto bg-editor-bg px-4 py-8 text-foreground">
      <div className="w-full max-w-xl space-y-4">
        <header className="flex items-center gap-3">
          {logoUrl && <img src={logoUrl} alt="" className="size-8" />}
          <h1 className="text-lg font-semibold">Activate ctrlyoke Pro</h1>
        </header>
        <p className="text-sm">{LICENSE_UI.LICENSE_GATE_INTRO}</p>
        {!connected && (
          <p className="text-xs text-warning-fg" role="status">
            Connecting to ctrlyoke…
          </p>
        )}
        {!acceptsCredentials && (
          <p
            className="rounded-sm border border-panel-border bg-input-bg p-3 text-xs"
            role="note"
          >
            {LICENSE_UI.LICENSE_GATE_INSECURE}
          </p>
        )}
        <LicenseSection licenseGate={{ acceptsCredentials }} />
        <p className="border-t border-panel-border pt-3 text-xs text-description-fg">
          {LICENSE_UI.LICENSE_GATE_FREE_ROUTES}
        </p>
      </div>
    </main>
  );
}
