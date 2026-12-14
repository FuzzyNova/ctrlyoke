import {
  useRef,
  useState,
  useEffect,
  useMemo,
  useCallback,
  type ReactNode,
} from "react";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useVsCodeApi, isStandalone } from "@hooks/useVsCodeApi";
import {
  HOST_KINDS,
  HOSTED_CERT_DOWNLOAD,
  LICENSE_UI,
  MESSAGE_TYPES,
  SETTING_PATHS,
  SETTING_SCOPES,
  SERVER_BIND_ADDRESSES,
} from "@root/types/DashboardConstants";
import {
  ICON_BG_COLOR_DEFAULT,
  ICON_FG_COLOR_DEFAULT,
} from "@root/types/IconColorDefaults";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { ActionButton } from "../shared/ActionButton";
import { CustomSelect } from "../shared/CustomSelect";
import { LocalNumberInput, LocalTextInput } from "../shared/LocalInputs";
import { PortListEditor } from "../shared/PortListEditor";
import { SettingInputRow } from "../shared/SettingInputRow";
import { InheritedDim } from "../shared/InheritedDim";
import { SettingRowInheritanceBoundary } from "../shared/SettingRowInheritanceBoundary";
import { SettingColorInput } from "../shared/SettingColorInput";
import { SettingToggleRow } from "../shared/SettingToggleRow";
import { Modal } from "../shared/Modal";
import { Button } from "../shared/Button";
import {
  describePendingRestart,
  isLoopbackAddress,
  toRunningServerSettings,
} from "./serverRestartPlan";
import appIconSvg from "../../../../../images/ctrlyoke-app-icon.svg?raw";
import { Icon } from "../shared/Icon";
import { LucideIcon } from "../shared/LucideIcon";
import { QrCode } from "lucide-react";
import { downloadBlob } from "@utils/download";
import { WebviewLog } from "@utils/logger";
import { isIosDevice } from "@utils/platform";
import { getServerCertLanCoverage } from "@utils/serverCertCoverage";
import {
  SERVER_THEME_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";
import {
  normalizePublicHostname,
  withUrlHostname,
} from "@root/utils/ServerPublicHostname";
import { settingsSearchSection } from "./settingsSearchAnchors";

function buildIconPreviewDataUrl(bgColor: string, fgColor: string): string {
  const svg = appIconSvg
    .replace(new RegExp(ICON_BG_COLOR_DEFAULT, "gi"), bgColor)
    .replace(new RegExp(ICON_FG_COLOR_DEFAULT, "gi"), fgColor);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

interface Props {
  settings: FullGlobalSettings;
  /**
   * The merged settings the server reads at its next start. `settings` is the
   * selected scope's own view, which a workspace value can override.
   */
  effectiveSettings?: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

export function ServerSection({
  settings,
  effectiveSettings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const server = settings.settings.server;
  const effectiveServer = (effectiveSettings ?? settings).settings.server;
  const sources = settings.sources as Record<string, SettingSource>;

  const serverRunning = useSettingsStore((state) => state.serverRunning);
  const licenseAccess = useSettingsStore((state) => state.licenseAccess);
  const setActiveTab = useUiStore((s) => s.setGlobalSettingsTab);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const availableIps = useSettingsStore((state) => state.availableIps);
  const serverBoundToAllInterfaces = useSettingsStore(
    (state) => state.serverBoundToAllInterfaces
  );
  const selectedDisplayIp = useSettingsStore(
    (state) => state.selectedDisplayIp
  );
  const portFallback = useSettingsStore((state) => state.portFallback);
  const serverRunningInfo = useSettingsStore(
    (state) => state.serverRunningInfo
  );
  const clientIsLocal = useSettingsStore((state) => state.clientIsLocal);
  const setSelectedDisplayIp = useSettingsStore(
    (state) => state.setSelectedDisplayIp
  );
  const vscode = useVsCodeApi();

  const lastCertGenerated = useSettingsStore((s) => s.lastCertGenerated);
  const certFlashCount = useSettingsStore((s) => s.certFlashCount);
  const lastTokenRegenerated = useSettingsStore((s) => s.lastTokenRegenerated);
  const tokenFlashCount = useSettingsStore((s) => s.tokenFlashCount);
  const lastCertDownloadSaved = useSettingsStore(
    (s) => s.lastCertDownloadSaved
  );
  const certDownloadFlashCount = useSettingsStore(
    (s) => s.certDownloadFlashCount
  );
  const [certPending, setCertPending] = useState(false);
  const [certFlash, setCertFlash] = useState(false);
  const [tokenPending, setTokenPending] = useState(false);
  const [tokenFlash, setTokenFlash] = useState(false);
  const [certDownloadPending, setCertDownloadPending] = useState(false);
  const [certDownloadFlash, setCertDownloadFlash] = useState(false);

  useEffect(() => {
    if (certFlashCount === 0) return;
    setCertPending(false);
    setCertFlash(true);
    const t = setTimeout(() => setCertFlash(false), 3000);
    return () => clearTimeout(t);
  }, [certFlashCount]);

  useEffect(() => {
    if (tokenFlashCount === 0) return;
    setTokenPending(false);
    setTokenFlash(true);
    const t = setTimeout(() => setTokenFlash(false), 2000);
    return () => clearTimeout(t);
  }, [tokenFlashCount]);

  // The download round trip replies whether the file was actually saved or
  // the native dialog was cancelled/failed — either way, clear the spinner;
  // only flash success when a file was actually written.
  useEffect(() => {
    if (certDownloadFlashCount === 0) return;
    setCertDownloadPending(false);
    if (!lastCertDownloadSaved) return;
    setCertDownloadFlash(true);
    const t = setTimeout(() => setCertDownloadFlash(false), 3000);
    return () => clearTimeout(t);
  }, [certDownloadFlashCount, lastCertDownloadSaved]);

  // Safety fallback: clear a stuck spinner if the extension never replies
  // (e.g. cert generation throws before it can send SERVER_CERT_GENERATED).
  useEffect(() => {
    if (!certPending) return;
    const t = setTimeout(() => setCertPending(false), 10000);
    return () => clearTimeout(t);
  }, [certPending]);

  useEffect(() => {
    if (!tokenPending) return;
    const t = setTimeout(() => setTokenPending(false), 10000);
    return () => clearTimeout(t);
  }, [tokenPending]);

  useEffect(() => {
    if (!certDownloadPending) return;
    const t = setTimeout(() => setCertDownloadPending(false), 10000);
    return () => clearTimeout(t);
  }, [certDownloadPending]);

  // The addresses a phone can use, offered under "Connect via". Detected LAN
  // addresses are reported only while the server really listens on all
  // interfaces, which is also the only case where the public hostname applies,
  // so it is offered (first, as the default) only alongside them. The public
  // hostname is part of remote access, so it is ignored without Pro or a trial.
  const publicHostname = licenseAccess.hasRemoteAccess
    ? normalizePublicHostname(server.publicHostname)
    : null;
  const connectAddresses = useMemo(
    () =>
      publicHostname && serverBoundToAllInterfaces
        ? [
            publicHostname,
            ...availableIps.filter((ip) => ip !== publicHostname),
          ]
        : availableIps,
    [publicHostname, availableIps, serverBoundToAllInterfaces]
  );
  const connectAddress =
    selectedDisplayIp && connectAddresses.includes(selectedDisplayIp)
      ? selectedDisplayIp
      : (connectAddresses[0] ?? null);

  const certExpired =
    lastCertGenerated != null &&
    new Date(lastCertGenerated.expiresAt) < new Date();
  const certLanCoverage = lastCertGenerated
    ? getServerCertLanCoverage(
        server.bindAddress,
        lastCertGenerated.sans,
        connectAddress
      )
    : null;

  const handleGenerateCert = useCallback(() => {
    setCertPending(true);
    vscode.postMessage({
      type: MESSAGE_TYPES.GENERATE_SERVER_CERT,
      scope: activeScope,
    });
  }, [vscode, activeScope]);

  const handleRegenerateToken = useCallback(() => {
    setTokenPending(true);
    vscode.postMessage({ type: MESSAGE_TYPES.REGENERATE_SERVER_TOKEN });
  }, [vscode]);

  const rowProps = { sources, onReset, activeScope };

  const fallbackPorts = useMemo(
    () => server.fallbackPorts ?? [],
    [server.fallbackPorts]
  );
  const handleAddFallbackPort = useCallback(
    (port: number) => {
      onUpdate("server.fallbackPorts", [...fallbackPorts, port]);
    },
    [onUpdate, fallbackPorts]
  );
  const handleRemoveFallbackPort = useCallback(
    (port: number) => {
      onUpdate(
        "server.fallbackPorts",
        fallbackPorts.filter((existing) => existing !== port)
      );
    },
    [onUpdate, fallbackPorts]
  );

  // Only surface the warning while it still describes the currently configured
  // port — if the user already edited the port field to work around the
  // conflict, the stale fallback from the last start no longer applies to it.
  const portFallbackForCurrentSetting =
    portFallback && portFallback.requestedPort === server.port
      ? portFallback
      : null;

  const listensOnAllInterfaces =
    server.bindAddress === SERVER_BIND_ADDRESSES.ALL_INTERFACES;
  const showIpSelector = listensOnAllInterfaces && connectAddresses.length > 1;

  const displayUrl = useMemo(
    () =>
      serverUrl && connectAddress
        ? withUrlHostname(serverUrl, connectAddress)
        : serverUrl,
    [serverUrl, connectAddress]
  );

  const [publicHostnameError, setPublicHostnameError] = useState(false);
  const handlePublicHostnameCommit = useCallback(
    (raw: string) => {
      if (raw.trim() === "") {
        setPublicHostnameError(false);
        onUpdate(SETTING_PATHS.SERVER_PUBLIC_HOSTNAME, "");
        return;
      }
      const normalized = normalizePublicHostname(raw);
      setPublicHostnameError(normalized === null);
      if (normalized !== null) {
        onUpdate(SETTING_PATHS.SERVER_PUBLIC_HOSTNAME, normalized);
      }
    },
    [onUpdate]
  );

  const certDownloadUrl = useMemo(() => {
    if (!server.tls?.enabled) return null;
    if (isStandalone) {
      return `${window.location.origin}${HOSTED_CERT_DOWNLOAD.PATH}`;
    }
    if (!displayUrl) return null;
    try {
      const u = new URL(displayUrl);
      u.pathname = HOSTED_CERT_DOWNLOAD.PATH;
      u.search = "";
      return u.toString();
    } catch {
      return null;
    }
  }, [server.tls?.enabled, displayUrl]);

  // Standalone (browser) only: the cert's own /cert endpoint is same-origin
  // there. iOS needs a real link to /cert, because that navigation is what
  // shows its profile-install prompt. Other platforms fetch the bytes in-page
  // and save them from a blob, because Chrome on Android pauses a link
  // download from a server whose certificate isn't trusted yet. That is
  // always the case here, since the user is downloading the cert in order to
  // trust it. The in-page fetch reuses the page's own "proceed anyway"
  // exception, and a blob download makes no second network request.
  const handleDownloadCert = useCallback(async () => {
    if (!certDownloadUrl) return;
    const downloadViaLink = () => {
      const link = document.createElement("a");
      link.href = certDownloadUrl;
      link.download = HOSTED_CERT_DOWNLOAD.FILENAME;
      link.click();
    };
    if (isIosDevice()) {
      downloadViaLink();
      return;
    }
    try {
      const response = await fetch(certDownloadUrl, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const bytes = await response.arrayBuffer();
      downloadBlob(
        HOSTED_CERT_DOWNLOAD.FILENAME,
        new Blob([bytes], { type: HOSTED_CERT_DOWNLOAD.CONTENT_TYPE })
      );
    } catch (error) {
      WebviewLog.warn(
        "[ServerSection] In-page certificate fetch failed; falling back to a direct link",
        error
      );
      downloadViaLink();
    }
  }, [certDownloadUrl]);

  // VS Code panel only: the webview can't drive an HTTP download through the
  // webview host, so ask the extension to save the cert via a native dialog.
  const handleDownloadCertInPanel = useCallback(() => {
    setCertDownloadPending(true);
    vscode.postMessage({ type: MESSAGE_TYPES.DOWNLOAD_SERVER_CERT });
  }, [vscode]);

  const generatedCertLocation =
    activeScope === SETTING_SCOPES.USER
      ? "~/.ctrlyoke/certs/"
      : ".ctrlyoke/certs/";

  const [showQr, setShowQr] = useState(false);
  const qrCanvasRef = useRef<HTMLCanvasElement>(null);
  const displayIpOptions = connectAddresses.map((address) => ({
    label:
      address === publicHostname ? `${address} (public hostname)` : address,
    value: address,
  }));
  const bindAddressOptions = [
    {
      label: "Localhost only (127.0.0.1)",
      value: SERVER_BIND_ADDRESSES.LOCALHOST,
    },
    {
      label:
        "All interfaces (0.0.0.0) — LAN access (WAN access with VPN or port forwarding)",
      value: SERVER_BIND_ADDRESSES.ALL_INTERFACES,
      description:
        "Pro feature — without Pro or an active remote-access trial, other devices get only the license activation page",
      descriptionClassName: "text-pro-brand font-bold",
    },
  ];

  // Local color state: onChange updates preview instantly without persisting.
  // onBlur commits via onUpdate, which persists to settings and triggers server-side PNG regeneration.
  const [localBg, setLocalBg] = useState(
    server.iconBgColor ?? ICON_BG_COLOR_DEFAULT
  );
  const [localFg, setLocalFg] = useState(
    server.iconFgColor ?? ICON_FG_COLOR_DEFAULT
  );
  const customIconEnabled = licenseAccess.isPro;
  // Sync local state if the persisted value changes externally (e.g., reset or another tab).
  useEffect(() => {
    setLocalBg(server.iconBgColor ?? ICON_BG_COLOR_DEFAULT);
  }, [server.iconBgColor]);
  useEffect(() => {
    setLocalFg(server.iconFgColor ?? ICON_FG_COLOR_DEFAULT);
  }, [server.iconFgColor]);

  useEffect(() => {
    if (showQr && qrCanvasRef.current && displayUrl) {
      import("qrcode").then((QRCode) =>
        QRCode.toCanvas(qrCanvasRef.current!, displayUrl, { width: 200 })
      );
    }
  }, [showQr, displayUrl]);

  function toggleServer(enable: boolean) {
    vscode.postMessage({
      type: enable ? MESSAGE_TYPES.ENABLE_SERVER : MESSAGE_TYPES.DISABLE_SERVER,
    });
  }

  // `ctrlyoke server` never reads autoStart; it starts when the command runs.
  const showAutoStart = serverRunningInfo
    ? serverRunningInfo.hostKind === HOST_KINDS.VSCODE
    : !isStandalone;
  const pendingChanges = useMemo(
    () =>
      serverRunning && serverRunningInfo
        ? describePendingRestart({
            running: serverRunningInfo.settings,
            saved: toRunningServerSettings(effectiveServer),
            certificateGeneratedSinceStart:
              lastCertGenerated != null &&
              Date.parse(lastCertGenerated.generatedAt) >
                serverRunningInfo.startedAt,
            tokenRegenerated: lastTokenRegenerated !== null,
            isBrowser: isStandalone,
            clientIsLocal,
          })
        : [],
    [
      serverRunning,
      serverRunningInfo,
      effectiveServer,
      lastCertGenerated,
      lastTokenRegenerated,
      clientIsLocal,
    ]
  );
  const restartWarnings = pendingChanges.flatMap((change) =>
    change.warning ? [change.warning] : []
  );
  const [confirmRestartOpen, setConfirmRestartOpen] = useState(false);
  const sendRestart = () => {
    setConfirmRestartOpen(false);
    vscode.postMessage({ type: MESSAGE_TYPES.RESTART_SERVER });
  };
  // A browser confirms a restart that changes its own address or cuts it off.
  const requestRestart = () => {
    if (restartWarnings.length > 0) setConfirmRestartOpen(true);
    else sendRestart();
  };
  const bindCutsOffThisDevice =
    isStandalone &&
    !clientIsLocal &&
    serverRunningInfo !== null &&
    isLoopbackAddress(
      effectiveServer.bindAddress ?? SERVER_BIND_ADDRESSES.LOCALHOST
    ) &&
    !isLoopbackAddress(serverRunningInfo.settings.bindAddress);

  return (
    // The Pro upsell and the session controls have no heading of their own,
    // so the page wrapper is searched under the Current session heading.
    <div
      className="space-y-4"
      {...settingsSearchSection("server.currentSession")}
    >
      {!licenseAccess.isPro && (
        <button
          type="button"
          onClick={() => setActiveTab("license")}
          aria-label="Unlock Pro Features"
          className="mb-3 flex w-full items-center gap-2 rounded-sm border border-pro-brand px-3 py-2 text-left hover:bg-pro-brand/10"
        >
          <Icon name="key" className="text-pro-brand" />
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-medium text-pro-brand">
              Unlock Pro Features
            </span>
            <span className="block text-xs text-description-fg">
              LAN/WAN access, HTTPS, and custom icon colors are all Pro
              features.
            </span>
          </span>
          <Icon name="chevron-right" className="text-pro-brand" />
        </button>
      )}

      <div className="space-y-3">
        {/* Enable on launch — the VS Code extension reads it; ctrlyoke server doesn't */}
        {showAutoStart && (
          <SettingToggleRow
            settingKey="server.autoStart"
            checked={server.autoStart}
            onChange={(value) =>
              onUpdate(SETTING_PATHS.SERVER_AUTO_START, value)
            }
            {...rowProps}
          />
        )}

        {/* Start, stop and restart. A browser can only restart: stopping
            the server would cut it off with no way to start it again. */}
        <div className="rounded-sm border border-panel-border p-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h4 className="text-sm text-foreground">Current session</h4>
              <div
                data-settings-search-ignore
                className="text-xs text-description-fg"
              >
                {isStandalone
                  ? "Most server settings take effect when the server restarts."
                  : serverRunning
                    ? "Server is running for this VS Code session."
                    : "Server is stopped for this VS Code session."}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              {serverRunning && (
                <button
                  type="button"
                  onClick={requestRestart}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  Restart server
                </button>
              )}
              {!isStandalone && (
                <button
                  type="button"
                  onClick={() => toggleServer(!serverRunning)}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  {serverRunning ? "Stop server" : "Start server"}
                </button>
              )}
            </div>
          </div>
          {pendingChanges.length > 0 && (
            <div
              className="space-y-1 border-t border-panel-border pt-2 text-xs"
              data-testid="server-pending-restart"
            >
              <p className="text-foreground">
                Restart the server to apply:{" "}
                {pendingChanges.map((change) => change.label).join(", ")}.
              </p>
              {restartWarnings.map((warning) => (
                <p
                  key={warning.text}
                  className={`flex items-baseline gap-1 ${warning.lockout ? "text-error-fg" : "text-warning-fg"}`}
                >
                  <Icon name="warning" className="shrink-0 translate-y-px" />
                  <span>{warning.text}</span>
                </p>
              ))}
            </div>
          )}
        </div>
        <Modal
          isOpen={confirmRestartOpen}
          onClose={() => setConfirmRestartOpen(false)}
          title="Restart the server?"
          size="sm"
          footer={
            <>
              <Button
                variant="secondary"
                size="md"
                onClick={() => setConfirmRestartOpen(false)}
              >
                Cancel
              </Button>
              <Button variant="primary" size="md" onClick={sendRestart}>
                Restart server
              </Button>
            </>
          }
        >
          <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">
            {restartWarnings.map((warning) => (
              <li key={warning.text}>{warning.text}</li>
            ))}
          </ul>
        </Modal>

        {/* URL display, copy, QR, regenerate token */}
        {serverRunning && displayUrl && (
          <div>
            {showIpSelector && (
              <SettingInputRow
                settingKey="server.displayAddress"
                id="server-display-ip"
              >
                <CustomSelect
                  id="server-display-ip"
                  value={connectAddress ?? ""}
                  onChange={setSelectedDisplayIp}
                  options={displayIpOptions}
                  triggerAriaLabel="Choose server connection address"
                  triggerTitle="Choose which detected IP address to display"
                />
              </SettingInputRow>
            )}
            <div className="flex items-center gap-2 p-2 bg-input-bg border border-input-border rounded-sm mt-2">
              <span
                className="w-2 h-2 rounded-full bg-indicator-success shrink-0"
                title="Server running"
              />
              <a
                href={displayUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-link-fg truncate flex-1 hover:underline"
              >
                {displayUrl}
              </a>
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(displayUrl)}
                title="Copy URL"
                aria-label="Copy URL"
                className="shrink-0 text-description-fg hover:text-foreground"
              >
                <Icon name="copy" />
              </button>
              <button
                type="button"
                onClick={() => setShowQr((v) => !v)}
                title="Show QR code to open on your phone"
                aria-label="Show QR code to open on your phone"
                className="shrink-0 text-description-fg hover:text-foreground"
              >
                <LucideIcon icon={QrCode} />
              </button>
            </div>

            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <ActionButton
                label="Regenerate token"
                pendingLabel="Regenerating…"
                successLabel="Token regenerated"
                icon="shield"
                pending={tokenPending}
                success={tokenFlash}
                onClick={handleRegenerateToken}
              />
              {lastTokenRegenerated !== null && !tokenFlash && (
                <span className="text-xs text-description-fg">
                  Restart the server for the new token to take effect.
                </span>
              )}
            </div>

            {showQr && (
              <div className="mt-2 flex flex-col items-center gap-1 p-3 bg-white rounded-sm">
                <canvas ref={qrCanvasRef} />
                <p className="text-xs text-description-fg">
                  Scan to open on your phone
                </p>
              </div>
            )}

            <div className="mt-2 space-y-1 text-xs text-description-fg italic">
              <p>
                ctrlyoke uses the token in this link instead of a user login.
                Treat the link like a password and share it only with people you
                trust. Select the QR code button next to the link to open
                ctrlyoke on your phone, then choose <em>Add to Home Screen</em>{" "}
                or <em>Install app</em> in your browser.
              </p>
              <p>
                Regenerate the token if this link is exposed or someone should
                no longer have access. Like changing a password, this
                invalidates the old link after the server restarts. Each
                workspace has its own token, so this only changes this
                workspace&apos;s link, and only its home-screen app needs to be
                added again. The same token is used whether VS Code or{" "}
                <code>ctrlyoke server</code> serves this workspace.
              </p>
            </div>
          </div>
        )}

        {/* Port, fallback ports, bind address — apply on restart; the
            restart bar above warns a browser about its address changing */}
        <div>
          <SettingInputRow
            settingKey="server.port"
            id="server-port"
            {...rowProps}
          >
            <LocalNumberInput
              id="server-port"
              value={server.port}
              onCommit={(v) => onUpdate("server.port", v)}
              className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border"
            />
          </SettingInputRow>
          {portFallbackForCurrentSetting && (
            <p className="mt-1 flex items-baseline gap-1 text-xs text-error-fg">
              <Icon name="warning" className="shrink-0 translate-y-px" />
              <span>
                Port {portFallbackForCurrentSetting.requestedPort} was already
                in use by another process — ctrlyoke started on port{" "}
                {portFallbackForCurrentSetting.actualPort} instead. Restart the
                server to try binding to port{" "}
                {portFallbackForCurrentSetting.requestedPort} again.
              </span>
            </p>
          )}
        </div>

        {/* Fallback ports — tried in order before an OS-assigned port; lets a
            workspace pin a stable, bookmarkable URL. */}
        <SettingInputRow
          settingKey="server.fallbackPorts"
          id="server-fallback-ports"
          {...rowProps}
        >
          <InheritedDim>
            <SettingRowInheritanceBoundary>
              <PortListEditor
                inputId="server-fallback-ports"
                ports={fallbackPorts}
                onAdd={handleAddFallbackPort}
                onRemove={handleRemoveFallbackPort}
              />
            </SettingRowInheritanceBoundary>
          </InheritedDim>
        </SettingInputRow>

        <div>
          <SettingInputRow
            settingKey="server.bindAddress"
            id="server-bind"
            {...rowProps}
          >
            <CustomSelect
              id="server-bind"
              value={server.bindAddress ?? SERVER_BIND_ADDRESSES.LOCALHOST}
              onChange={(value) => onUpdate("server.bindAddress", value)}
              schemaPath="server.bindAddress"
              options={bindAddressOptions}
              triggerAriaLabel="Choose server bind address"
              triggerTitle="Choose whether the server listens only on localhost or all interfaces"
            />
          </SettingInputRow>
          {bindCutsOffThisDevice && (
            <p className="mt-1 flex items-baseline gap-1 text-xs text-error-fg">
              <Icon name="warning" className="shrink-0 translate-y-px" />
              <span>
                After a restart this device can&apos;t reconnect: only a browser
                on the computer running ctrlyoke can.
              </span>
            </p>
          )}
          {!licenseAccess.hasRemoteAccess && listensOnAllInterfaces && (
            <ProUpsellNote className="mt-1">
              {LICENSE_UI.REMOTE_CLIENTS_GATED}
            </ProUpsellNote>
          )}
        </div>

        {/* Public hostname — only meaningful for an all-interfaces server */}
        {listensOnAllInterfaces && (
          <div className="relative rounded-sm border border-pro-brand px-3 pb-3 pt-2">
            <span className="absolute -top-2 right-2 bg-panel-bg px-1 text-xxs text-pro-brand">
              Pro Feature
            </span>
            <SettingInputRow
              settingKey="server.publicHostname"
              id="server-public-hostname"
              {...rowProps}
            >
              <LocalTextInput
                id="server-public-hostname"
                value={server.publicHostname ?? ""}
                placeholder="my-pc.example.ts.net"
                onCommit={handlePublicHostnameCommit}
                aria-invalid={publicHostnameError || undefined}
                spellCheck={false}
                className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground font-mono focus:outline-hidden focus:border-focus-border disabled:cursor-not-allowed disabled:opacity-50"
              />
            </SettingInputRow>
            {publicHostnameError && (
              <p className="mt-1 flex items-baseline gap-1 text-xs text-error-fg">
                <Icon name="warning" className="shrink-0 translate-y-px" />
                <span>
                  Enter just a hostname or IPv4 address, such as
                  my-pc.example.ts.net, without https://, a port, or a path.
                </span>
              </p>
            )}
          </div>
        )}
      </div>

      {/* Theme — visible to all clients; it is the browser dashboard's own look */}
      <SettingInputRow
        settingKey="server.theme"
        id="server-theme"
        {...rowProps}
      >
        <CustomSelect
          id="server-theme"
          value={server.theme}
          onChange={(v) => onUpdate("server.theme", v)}
          schemaPath="server.theme"
          options={toSelectOptions(SERVER_THEME_OPTIONS_META, "server.theme")}
        />
      </SettingInputRow>

      {/* Icon Colors — visible to all clients; live SVG preview, colors persist on blur */}
      <div
        className="relative mt-3 rounded-sm border border-pro-brand px-3 pb-3 pt-2"
        {...settingsSearchSection("server.iconColors")}
      >
        <span className="absolute -top-2 right-2 bg-panel-bg px-1 text-xxs text-pro-brand">
          Pro Feature
        </span>
        <h4 className="text-xs font-semibold uppercase text-description-fg mb-2 tracking-wide">
          Icon Colors
        </h4>
        <div className="mb-2 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <SettingInputRow
                settingKey="server.iconBgColor"
                id="icon-bg-color"
                {...rowProps}
              >
                <SettingColorInput
                  id="icon-bg-color"
                  value={server.iconBgColor ?? ICON_BG_COLOR_DEFAULT}
                  onPreview={setLocalBg}
                  onCommit={(color) => {
                    if (customIconEnabled)
                      onUpdate("server.iconBgColor", color);
                  }}
                  disabled={!customIconEnabled}
                  title="Icon background color"
                />
              </SettingInputRow>
            </div>
            <div>
              <SettingInputRow
                settingKey="server.iconFgColor"
                id="icon-fg-color"
                {...rowProps}
              >
                <SettingColorInput
                  id="icon-fg-color"
                  value={server.iconFgColor ?? ICON_FG_COLOR_DEFAULT}
                  onPreview={setLocalFg}
                  onCommit={(color) => {
                    if (customIconEnabled)
                      onUpdate("server.iconFgColor", color);
                  }}
                  disabled={!customIconEnabled}
                  title="Icon foreground color"
                />
              </SettingInputRow>
            </div>
          </div>
          <div className="flex justify-center rounded-sm border border-panel-border bg-editor-bg p-4">
            <img
              src={buildIconPreviewDataUrl(localBg, localFg)}
              alt="Icon preview"
              width={72}
              height={72}
              className="h-[72px] w-[72px] rounded-sm"
            />
          </div>
        </div>
        <p className="text-xs text-description-fg italic">
          SVG favicon and PWA icon update immediately. PNG icon clients (iOS
          &lt; 26 homescreen) use the colors saved at the last settings update.
        </p>
        {!customIconEnabled && (
          <ProUpsellNote className="mt-1">
            {LICENSE_UI.CUSTOM_ICON_UPSELL}
          </ProUpsellNote>
        )}
      </div>

      {/* HTTPS / TLS */}
      <fieldset
        className="relative mt-3 rounded-sm border border-pro-brand px-3 pb-3 pt-2"
        {...settingsSearchSection("server.tls")}
      >
        <span className="absolute -top-2 right-2 bg-panel-bg px-1 text-xxs text-pro-brand">
          Pro Feature
        </span>
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          HTTPS / TLS
        </h3>
        <SettingToggleRow
          settingKey="server.tls.enabled"
          checked={server.tls?.enabled ?? false}
          onChange={(v) => onUpdate("server.tls.enabled", v)}
          {...rowProps}
        />
        <div className="text-xs text-description-fg italic">
          HTTPS is required for push notifications on mobile browsers, and is
          generally recommended for secure communication. You can provide your
          own TLS certificate and private key, or generate a self-signed
          certificate directly from the dashboard. Changes take effect on server
          restart.
        </div>

        {server.tls?.enabled && (
          <div className="space-y-3 mt-3">
            <SettingInputRow
              settingKey="server.tls.certPath"
              id="tls-cert-path"
              {...rowProps}
            >
              <LocalTextInput
                id="tls-cert-path"
                value={server.tls?.certPath ?? ""}
                placeholder="/path/to/cert.pem"
                onCommit={(v) => onUpdate("server.tls.certPath", v)}
                className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground font-mono focus:outline-hidden focus:border-focus-border"
              />
            </SettingInputRow>
            <SettingInputRow
              settingKey="server.tls.keyPath"
              id="tls-key-path"
              {...rowProps}
            >
              <LocalTextInput
                id="tls-key-path"
                value={server.tls?.keyPath ?? ""}
                placeholder="/path/to/key.pem"
                onCommit={(v) => onUpdate("server.tls.keyPath", v)}
                className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground font-mono focus:outline-hidden focus:border-focus-border"
              />
            </SettingInputRow>
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-start gap-2">
                <ActionButton
                  label="Generate self-signed certificate"
                  pendingLabel="Generating…"
                  successLabel="Cert generated"
                  icon="key"
                  pending={certPending}
                  success={certFlash}
                  onClick={handleGenerateCert}
                />
                {certDownloadUrl && !certFlash && (
                  <ActionButton
                    label="Download certificate"
                    pendingLabel="Saving…"
                    successLabel="Certificate saved"
                    icon="download"
                    pending={certDownloadPending}
                    success={certDownloadFlash}
                    onClick={
                      isStandalone
                        ? () => void handleDownloadCert()
                        : handleDownloadCertInPanel
                    }
                    title={
                      isStandalone
                        ? "Download the server certificate to install on this device"
                        : "Save the server certificate to install on a phone or tablet"
                    }
                  />
                )}
              </div>
              {lastCertGenerated && (
                <div
                  className={`text-xs space-y-0.5 ${certFlash ? "text-indicator-success" : ""}`}
                >
                  {certExpired ? (
                    <p className="flex items-baseline gap-1 text-error-fg font-medium">
                      <Icon name="warning" />
                      <span>
                        Certificate expired{" "}
                        {new Date(
                          lastCertGenerated.expiresAt
                        ).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </span>
                    </p>
                  ) : (
                    <p className={certFlash ? "" : "text-description-fg"}>
                      Valid{" "}
                      {new Date(
                        lastCertGenerated.generatedAt
                      ).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                      {" → "}
                      {new Date(lastCertGenerated.expiresAt).toLocaleDateString(
                        undefined,
                        {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        }
                      )}
                    </p>
                  )}
                  {lastCertGenerated.sans.length > 0 && (
                    <p
                      className={`font-mono ${certFlash ? "" : "text-description-fg"}`}
                    >
                      {lastCertGenerated.sans.join(" · ")}
                    </p>
                  )}
                  {certLanCoverage && !certLanCoverage.covered && (
                    <p className="flex items-baseline gap-1 text-warning-fg">
                      <Icon name="warning" />
                      <span>
                        {certLanCoverage.address
                          ? `This certificate doesn't cover ${certLanCoverage.address}, so phones connecting to it will show a certificate warning.`
                          : "This certificate only covers this computer, so phones on your network will show a certificate warning."}{" "}
                        Generate the certificate again, then restart the server
                        and reinstall it on your phone.
                      </span>
                    </p>
                  )}
                </div>
              )}
            </div>
            <p className="text-xs text-description-fg italic">
              The generated cert is saved to{" "}
              <code>{generatedCertLocation}</code>
              {activeScope === SETTING_SCOPES.WORKSPACE
                ? " in the current workspace and gitignored."
                : " in your user ctrlyoke folder."}{" "}
              Browsers will show a warning on first visit — click proceed to
              continue. Changes take effect on server restart.
            </p>
            <CertInstallHelp onDevice={isStandalone} />
          </div>
        )}
      </fieldset>
    </div>
  );
}

const SECONDARY_BUTTON_CLASS =
  "px-2 py-1 text-xs bg-btn-secondary-bg text-btn-secondary-fg border border-btn-border rounded-sm hover:bg-btn-secondary-hover";

/** A gated feature's upsell message followed by the Pro pricing link. */
function ProUpsellNote({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return (
    <p className={`text-xs text-description-fg ${className}`}>
      {children}{" "}
      <a
        href={LICENSE_UI.PRICING_URL}
        target="_blank"
        rel="noreferrer"
        className="text-link-fg hover:underline"
      >
        View Pro pricing
      </a>
    </p>
  );
}

/** A menu path or button name inside the italic help text, set upright so
 * the thing to tap stands out from the explanation around it. */
function MenuPath({ children }: { children: ReactNode }) {
  return <span className="not-italic text-foreground">{children}</span>;
}

/** A titled list of help items: numbered steps, or bullets for alternatives. */
function HelpSteps({
  title,
  bulleted = false,
  children,
}: {
  title: string;
  bulleted?: boolean;
  children: ReactNode;
}) {
  const List = bulleted ? "ul" : "ol";
  return (
    <div>
      <p className="font-semibold">{title}</p>
      <List
        className={`${bulleted ? "list-disc" : "list-decimal"} pl-5 space-y-0.5`}
      >
        {children}
      </List>
    </div>
  );
}

/**
 * The opening steps every platform shares: get ctrlyoke open on the device,
 * then download the cert there. From the VS Code panel that starts with the
 * QR code; on the device itself the download button sits just above.
 */
function CertDownloadSteps({
  onDevice,
  afterDownload,
}: {
  onDevice: boolean;
  afterDownload?: ReactNode;
}) {
  if (onDevice) {
    return (
      <li>
        Tap <MenuPath>Download certificate</MenuPath> above{afterDownload}.
      </li>
    );
  }
  return (
    <>
      <li>
        Select{" "}
        <LucideIcon
          icon={QrCode}
          size={12}
          aria-label="the QR code button"
          className="align-[-2px] not-italic text-foreground"
        />{" "}
        next to the server link above to show the QR code, then scan it with the
        device&apos;s camera to open ctrlyoke in its browser.
      </li>
      <li>
        On the device, open <MenuPath>Settings → Server</MenuPath> and tap{" "}
        <MenuPath>Download certificate</MenuPath>
        {afterDownload}.
      </li>
    </>
  );
}

/** Per-platform steps for trusting the downloaded server certificate and
 * installing the dashboard as an app. `onDevice` is true in the browser
 * dashboard, which is already open on the phone or tablet being set up. */
function CertInstallHelp({
  onDevice,
  className = "",
}: {
  onDevice: boolean;
  className?: string;
}) {
  return (
    <div
      className={`text-xs text-description-fg italic space-y-2 ${className}`}
    >
      <HelpSteps title="iPhone / iPad (Safari, iOS 18.2+)">
        <CertDownloadSteps
          onDevice={onDevice}
          afterDownload={
            <>
              , then <MenuPath>Allow</MenuPath>
            </>
          }
        />
        <li>
          Install the profile:{" "}
          <MenuPath>Settings → General → VPN &amp; Device Management</MenuPath>.
        </li>
        <li>
          Turn on full trust for <em>ctrlyoke Local CA</em>:{" "}
          <MenuPath>
            Settings → General → About → Certificate Trust Settings
          </MenuPath>
          . Easy to miss, and required.
        </li>
      </HelpSteps>
      <HelpSteps title="Android (Chrome)">
        <CertDownloadSteps onDevice={onDevice} />
        <li>
          Install it from the Settings app (tapping the downloaded file
          won&apos;t):{" "}
          <MenuPath>
            Settings → Security &amp; privacy → More security settings
          </MenuPath>
          , then:
          <ul className="list-disc pl-5">
            <li>
              Samsung:{" "}
              <MenuPath>Install from device storage → CA certificate</MenuPath>
            </li>
            <li>
              Pixel and most others:{" "}
              <MenuPath>
                Encryption &amp; credentials → Install a certificate → CA
                certificate
              </MenuPath>
            </li>
          </ul>
          Not there? Search Settings for &quot;CA certificate&quot;.
        </li>
        <li>
          Tap <MenuPath>Install anyway</MenuPath> and pick{" "}
          <MenuPath>{HOSTED_CERT_DOWNLOAD.FILENAME}</MenuPath>.
        </li>
        <li>
          Fully quit Chrome (swipe every window away in Recent apps) and reopen
          it. Until then it still treats the cert as untrusted.
        </li>
      </HelpSteps>
      <HelpSteps title="Install the app" bulleted>
        <li>
          Android: Chrome&apos;s{" "}
          <MenuPath>⋮ → Install and create shortcut → Install</MenuPath> (older
          versions: <MenuPath>Install app</MenuPath>).{" "}
          <MenuPath>Create shortcut</MenuPath> only opens a Chrome tab.
        </li>
        <li>
          iPhone / iPad: Safari&apos;s{" "}
          <MenuPath>Share → Add to Home Screen</MenuPath>.
        </li>
      </HelpSteps>
    </div>
  );
}
