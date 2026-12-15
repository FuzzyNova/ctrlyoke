/**
 * Set by the `media` dev host (scripts/dev-host.mjs). VS Code starts the
 * ctrlyoke panel's webview only once the panel is opened, and a fresh media
 * host opens the Getting Started walkthrough instead. Without the panel's
 * webview nobody captures VS Code's theme colors, so the hosted dashboard the
 * captures screenshot never follows a theme switch.
 */
export const REVEAL_DASHBOARD_ENV = "CTRLYOKE_DEV_REVEAL_DASHBOARD";

export function shouldRevealDashboard(
  environment: NodeJS.ProcessEnv = process.env
): boolean {
  return environment[REVEAL_DASHBOARD_ENV] === "1";
}
