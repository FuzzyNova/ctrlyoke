(function () {
  "use strict";

  // Replaced at request time by HostedStandaloneShimScript so message names and
  // timing thresholds remain single-sourced with the TypeScript server.
  const CONNECTION_CONFIG = "__CTRLYOKE_HOSTED_CONNECTION_CONFIG__";

  // Generate a stable per-tab ID so each browser tab tracks its own state.
  // sessionStorage survives page refreshes, but a real browser/PWA close clears
  // it. Mirror the most recent state in localStorage so reopening the only tab
  // can recover unsent prompt text even when the tab gets a new session id.
  const WORKSPACE_KEY = CONNECTION_CONFIG.workspaceKey;
  const STORAGE_VERSION = 1;
  const scopedKey = (key) => `${key}-${WORKSPACE_KEY}`;
  const TAB_ID_KEY = scopedKey("fpTabId");
  const LAST_TAB_ID_KEY = scopedKey("fpLastTabId");
  const OPEN_TABS_KEY = scopedKey("fpOpenTabs");
  const LAST_STATE_KEY = `fpState-${WORKSPACE_KEY}-last`;
  const OPEN_TAB_STALE_MS = 15000;
  const HEARTBEAT_MS = 5000;

  function randomId() {
    return Math.random().toString(36).slice(2);
  }

  function readJson(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
    } catch {
      localStorage.removeItem(key);
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* best-effort persistence */
    }
  }

  function getOpenTabs(now) {
    const rawTabs = readJson(OPEN_TABS_KEY, {});
    const tabs =
      rawTabs && typeof rawTabs === "object" && !Array.isArray(rawTabs)
        ? rawTabs
        : {};
    for (const [id, lastSeen] of Object.entries(tabs)) {
      if (typeof lastSeen !== "number" || now - lastSeen > OPEN_TAB_STALE_MS) {
        delete tabs[id];
      }
    }
    return tabs;
  }

  let tabId = sessionStorage.getItem(TAB_ID_KEY);
  if (!tabId) {
    const now = Date.now();
    const openTabs = getOpenTabs(now);
    const lastTabId = localStorage.getItem(LAST_TAB_ID_KEY);
    tabId =
      lastTabId && !Object.prototype.hasOwnProperty.call(openTabs, lastTabId)
        ? lastTabId
        : randomId();
    sessionStorage.setItem(TAB_ID_KEY, tabId);
  }
  window.__CTRLYOKE_CLIENT_ID__ = tabId;
  localStorage.setItem(LAST_TAB_ID_KEY, tabId);
  const STATE_KEY = `fpState-${WORKSPACE_KEY}-${tabId}`;

  // ---- Page lifecycle diagnostics -------------------------------------------
  // A reload after an iOS memory kill and a reload after a clean unload look the
  // same to the server. This record in sessionStorage, which survives that
  // reload, lets the new page say which it was and what the previous page was
  // doing when it went quiet. Logged as [HostedPageLifecycle].
  const PAGE_RECORD_KEY = scopedKey("fpPageLifecycle");
  const PAGE_LOAD_ID = `${Date.now().toString(36)}-${randomId()}`;
  const LARGE_INBOUND_CHARS =
    CONNECTION_CONFIG.pageLifecycle.LARGE_INBOUND_MESSAGE_CHARS;

  function readSessionRecord() {
    try {
      const parsed = JSON.parse(
        sessionStorage.getItem(PAGE_RECORD_KEY) || "null"
      );
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : null;
    } catch {
      return null;
    }
  }

  function writeSessionRecord(record) {
    try {
      sessionStorage.setItem(PAGE_RECORD_KEY, JSON.stringify(record));
    } catch {
      /* best-effort persistence */
    }
  }

  function navigationTypeName() {
    try {
      const entry = performance.getEntriesByType("navigation")[0];
      return entry ? entry.type : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  function describeStartup(previous) {
    const prefix = `[HostedPageLifecycle] startup pageLoad=${PAGE_LOAD_ID} navigationType=${navigationTypeName()}`;
    if (!previous) {
      return {
        level: CONNECTION_CONFIG.logLevels.info,
        message: `${prefix} classification=fresh-navigation`,
      };
    }
    const previousDetails =
      `previousPageLoad=${previous.pageLoadId} ` +
      `previousLastAliveAgoMs=${Date.now() - Number(previous.lastAliveAt || 0)} ` +
      `previousLastLargeInboundChars=${previous.lastLargeInboundChars ?? 0} ` +
      `previousLargeInboundInProgress=${!!previous.largeInboundInProgress} ` +
      `previousExitPersisted=${!!previous.exitPersisted}`;
    if (previous.cleanExit) {
      return {
        level: CONNECTION_CONFIG.logLevels.info,
        message: `${prefix} classification=reload-after-clean-unload ${previousDetails}`,
      };
    }
    // No pagehide/beforeunload and no resume since: the page was killed, not closed.
    return {
      level: CONNECTION_CONFIG.logLevels.warn,
      message: `${prefix} classification=reload-after-page-vanished-without-pagehide ${previousDetails}`,
    };
  }

  const previousPage = readSessionRecord();
  const startupLog = describeStartup(previousPage);
  const pageRecord = {
    pageLoadId: PAGE_LOAD_ID,
    lastAliveAt: Date.now(),
    cleanExit: false,
    exitPersisted: false,
    lastLargeInboundChars: 0,
    largeInboundInProgress: false,
  };
  writeSessionRecord(pageRecord);

  function markPageAlive() {
    pageRecord.lastAliveAt = Date.now();
    writeSessionRecord(pageRecord);
  }

  function markPageResumed() {
    pageRecord.cleanExit = false;
    pageRecord.exitPersisted = false;
    markPageAlive();
  }

  function recordPageExit(event) {
    pageRecord.cleanExit = true;
    pageRecord.exitPersisted = !!(event && event.persisted);
    markPageAlive();
  }

  function markTabOpen() {
    const tabs = getOpenTabs(Date.now());
    tabs[tabId] = Date.now();
    writeJson(OPEN_TABS_KEY, tabs);
  }

  function markTabClosed() {
    const tabs = getOpenTabs(Date.now());
    delete tabs[tabId];
    writeJson(OPEN_TABS_KEY, tabs);
  }

  markTabOpen();
  setInterval(() => {
    markTabOpen();
    markPageAlive();
  }, HEARTBEAT_MS);
  window.addEventListener("pagehide", markTabClosed);
  window.addEventListener("beforeunload", markTabClosed);
  window.addEventListener("pagehide", recordPageExit);
  window.addEventListener("beforeunload", recordPageExit);

  let _state = {};
  try {
    const persistedState = localStorage.getItem(STATE_KEY);
    const lastState = localStorage.getItem(LAST_STATE_KEY);
    const parsedState = JSON.parse(persistedState || lastState || "null");
    _state =
      parsedState &&
      typeof parsedState === "object" &&
      !Array.isArray(parsedState) &&
      parsedState.storageVersion === STORAGE_VERSION
        ? parsedState
        : { storageVersion: STORAGE_VERSION };
  } catch {
    localStorage.removeItem(STATE_KEY);
    localStorage.removeItem(LAST_STATE_KEY);
    _state = { storageVersion: STORAGE_VERSION };
  }
  let ws;
  setTransportState(CONNECTION_CONFIG.transportStates.CONNECTING);
  let reconnectTimer;
  let connectWatchdogTimer;
  let reconnectAttempt = 0;
  let reactReady = false;
  let pageUnloading = false;
  let readySentForSocket = false;
  let lastSentReadyPreferredViewAddress;
  let lastReadyMessage;
  let hiddenAtMs;
  let lastForegroundRefreshAt = 0;
  let lastInboundAt = Date.now();
  let lastHeartbeatAt;
  let foregroundProbe;
  const reconnectDelaysMs = [250, 500, 1000, 1500, 2000];
  const foregroundRefreshDebounceMs = 1000;
  const pendingOutbound = [];
  // iOS Safari rejects WSS to self-signed certs even after the HTTPS warning is
  // accepted. The cert rejection manifests identically to the "stuck CONNECTING"
  // bug (watchdog fires, close event, immediate reconnect — repeat forever).
  // Track consecutive sockets that never reach OPEN; once we hit the threshold
  // stop reconnecting and show an actionable error banner.
  let consecutiveConnectFailures = 0;
  const MAX_CONNECT_FAILURES = 5;
  // Attempts the connect watchdog abandoned since the last successful open. Each
  // one lengthens the next attempt's allowance: with a fixed limit, a link whose
  // handshake takes longer than it could never connect, however often it retried.
  let connectTimeouts = 0;
  // When the current run of attempts began; undefined while connected.
  let connectingSince;
  let connectionBannerShown = false;
  const pendingInbound = [];
  // Millisecond timestamp until which an expected server restart is in progress.
  // While active, connection failures don't count toward the banner threshold.
  // Set by window.__cyExpectServerRestart() called from DEV_RESTARTING handler.
  let serverRestartExpectedUntil = 0;

  function setTransportState(state) {
    if (window.__ctrlyokeTransportState === state) return;
    window.__ctrlyokeTransportState = state;
    window.__ctrlyokeTransportConnected =
      state === CONNECTION_CONFIG.transportStates.CONNECTED;
    window.dispatchEvent(new Event(CONNECTION_CONFIG.transportStateEvent));
  }

  function markConnecting() {
    setTransportState(
      connectTimeouts >= CONNECTION_CONFIG.SLOW_CONNECTION_TIMEOUTS
        ? CONNECTION_CONFIG.transportStates.SLOW
        : CONNECTION_CONFIG.transportStates.CONNECTING
    );
  }

  function connectTimeoutMs() {
    const steps = CONNECTION_CONFIG.CONNECT_TIMEOUT_STEPS_MS;
    return steps[Math.min(connectTimeouts, steps.length - 1)];
  }

  function getWebSocketUrl() {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const token = new URLSearchParams(location.search).get("token") ?? "";
    // Send our persistent tabId as the client identity. tabId is stable across a
    // close/reopen of the same tab or PWA (reused from localStorage once the old
    // instance goes stale) yet distinct for genuinely-simultaneous tabs. The server
    // adopts it as the clientId so a reopened PWA is recognized as the SAME client —
    // keeping controller status and its keyed terminal viewport size — instead of
    // getting a fresh id every connection.
    return (
      `${protocol}//${location.host}/ws?token=${encodeURIComponent(token)}` +
      `&clientId=${encodeURIComponent(tabId)}`
    );
  }

  function isReadyMessage(msg) {
    return !!msg && msg.type === CONNECTION_CONFIG.readyType;
  }

  function sendNow(socket, msg) {
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      return false;
    }
    if (isReadyMessage(msg)) {
      readySentForSocket = true;
      lastSentReadyPreferredViewAddress = JSON.stringify(
        msg.preferredViewAddress
      );
    }
    return true;
  }

  function connectionLog(level, message, replayOnReconnect) {
    const diagnostic = {
      type: CONNECTION_CONFIG.logMessageType,
      level,
      message: `[standalone-shim] ${message}`,
    };
    const sent =
      ws && ws.readyState === WebSocket.OPEN ? sendNow(ws, diagnostic) : false;
    if (!sent || replayOnReconnect) {
      pendingOutbound.push(diagnostic);
    }
  }

  function flushOutbound() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    while (pendingOutbound.length > 0) {
      const msg = pendingOutbound.shift();
      if (!sendNow(ws, msg)) {
        pendingOutbound.unshift(msg);
        break;
      }
    }
  }

  // The inline-projection chain the URL names (`inline=<seg>/<seg>`), mirroring
  // `parseInlinePathKey`. An unreadable key is ignored, leaving the base.
  function getUrlInlinePath() {
    const key = new URLSearchParams(location.search).get("inline");
    if (!key || !key.trim()) return undefined;
    const segments = key.split(CONNECTION_CONFIG.inlinePathSeparator);
    return segments.every((segment) => segment.length > 0)
      ? segments
      : undefined;
  }

  function getUrlViewAddress() {
    const params = new URLSearchParams(location.search);
    const workflowKey = params.get("workflowKey");
    const runRef = params.get("runRef");
    if (!workflowKey || !workflowKey.trim()) return undefined;
    const kinds = CONNECTION_CONFIG.viewAddressKinds;
    const base =
      runRef && runRef.trim()
        ? { workflowKey, kind: kinds.RUN, runRef }
        : { workflowKey, kind: kinds.DRAFT };
    const inlinePath = getUrlInlinePath();
    return inlinePath
      ? { workflowKey, kind: kinds.INLINE, base, inlinePath }
      : base;
  }

  function buildReadyMessage() {
    const preferredViewAddress = getUrlViewAddress();
    const baseReadyMessage = lastReadyMessage || {
      type: CONNECTION_CONFIG.readyType,
    };
    const { preferredViewAddress: _ignored, ...readyMessage } =
      baseReadyMessage;
    return {
      ...readyMessage,
      ...(preferredViewAddress ? { preferredViewAddress } : {}),
    };
  }

  // READY registers a socket and replays the whole workflow to it, so each
  // socket gets exactly one from the shim. A live socket keeps the server's
  // binding for this tab, and its view only moves through messages the server
  // handled — the URL follows those navigations, it does not lead them. Re-
  // sending READY because the URL changed (as the foreground probe used to)
  // replayed multi-megabyte state a second time over the same connection and
  // flipped the tab between workflows while the copies landed.
  function sendReadyIfNeeded(socket) {
    if (readySentForSocket) return false;
    return sendNow(socket, buildReadyMessage());
  }

  function dispatchToReact(msg) {
    if (!reactReady) {
      pendingInbound.push(msg);
      return;
    }
    window.dispatchEvent(new MessageEvent("message", { data: msg }));
  }

  function flushInbound() {
    if (!reactReady) return;
    while (pendingInbound.length > 0) {
      window.dispatchEvent(
        new MessageEvent("message", { data: pendingInbound.shift() })
      );
    }
  }

  function refreshReadyState() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    sendReadyIfNeeded(ws);
    flushOutbound();
  }

  function applyThemeVars(vars) {
    const style = document.documentElement.style;
    for (const [k, v] of Object.entries(vars)) style.setProperty(k, v);
    // Replicate VS Code's body classes so theme detection and body-class CSS
    // (e.g. the --cy-syntax-* palette) work in the browser. High-contrast
    // light carries both high-contrast classes, exactly as in VS Code.
    const kind = vars[CONNECTION_CONFIG.themeKindCssVar];
    if (!kind) return;
    const bodyClasses =
      CONNECTION_CONFIG.themeBodyClassesByKind[kind] ||
      CONNECTION_CONFIG.fallbackThemeBodyClasses;

    const applyBodyClass = () => {
      if (!document.body) return;
      document.body.classList.remove(...CONNECTION_CONFIG.allThemeBodyClasses);
      document.body.classList.add(...bodyClasses);
    };

    if (document.body) {
      applyBodyClass();
    } else {
      document.addEventListener("DOMContentLoaded", applyBodyClass, {
        once: true,
      });
    }
  }

  function handleInboundMessage(event) {
    const chars = typeof event.data === "string" ? event.data.length : 0;
    if (chars < LARGE_INBOUND_CHARS) {
      routeInboundMessage(event);
      return;
    }
    // Recorded before the parse, so a page killed while parsing or dispatching
    // this frame leaves its size for the next page to report.
    pageRecord.lastLargeInboundChars = chars;
    pageRecord.largeInboundInProgress = true;
    writeSessionRecord(pageRecord);
    try {
      routeInboundMessage(event);
    } finally {
      pageRecord.largeInboundInProgress = false;
      writeSessionRecord(pageRecord);
    }
  }

  function routeInboundMessage(event) {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    lastInboundAt = Date.now();

    if (msg.type === CONNECTION_CONFIG.heartbeatType) {
      lastHeartbeatAt = lastInboundAt;
      const socket = event.currentTarget || ws;
      if (socket && socket.readyState === WebSocket.OPEN) {
        sendNow(socket, {
          type: CONNECTION_CONFIG.heartbeatAckType,
          id: msg.id,
        });
      }
      return;
    }

    if (msg.type === CONNECTION_CONFIG.heartbeatAckType) {
      if (foregroundProbe && msg.id === foregroundProbe.id) {
        const elapsedMs = Date.now() - foregroundProbe.startedAt;
        window.clearTimeout(foregroundProbe.timer);
        foregroundProbe = undefined;
        connectionLog(
          CONNECTION_CONFIG.logLevels.debug,
          `foreground probe acknowledged afterMs=${elapsedMs}`
        );
        refreshReadyState();
      }
      return;
    }

    // Theme var updates: apply directly to :root without going through React
    if (msg.type === CONNECTION_CONFIG.themeVarsUpdatedType) {
      applyThemeVars(msg.vars || {});
      return;
    }

    // All other messages: dispatch to useInboundMessageRouter via window.addEventListener('message', ...).
    // Messages that arrive before React sends READY are buffered so initial state
    // cannot be lost during refresh or slow bundle startup.
    dispatchToReact(msg);
  }

  function clearConnectWatchdog() {
    if (!connectWatchdogTimer) return;
    window.clearTimeout(connectWatchdogTimer);
    connectWatchdogTimer = undefined;
  }

  function clearForegroundProbe(socket) {
    if (!foregroundProbe || (socket && foregroundProbe.socket !== socket)) {
      return;
    }
    window.clearTimeout(foregroundProbe.timer);
    foregroundProbe = undefined;
  }

  function startForegroundProbe(reason) {
    if (!ws || ws.readyState !== WebSocket.OPEN || foregroundProbe) return;
    const socket = ws;
    const id = `browser-${tabId}-${Date.now()}-${randomId()}`;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => {
      if (!foregroundProbe || foregroundProbe.id !== id) return;
      foregroundProbe = undefined;
      connectionLog(
        CONNECTION_CONFIG.logLevels.warn,
        `foreground probe timed out reason=${reason} timeoutMs=${CONNECTION_CONFIG.FOREGROUND_PROBE_TIMEOUT_MS} lastInboundAgoMs=${Date.now() - lastInboundAt}`,
        true
      );
      reconnectNow(`foreground probe timeout: ${reason}`);
    }, CONNECTION_CONFIG.FOREGROUND_PROBE_TIMEOUT_MS);
    foregroundProbe = { id, reason, socket, startedAt, timer };
    connectionLog(
      CONNECTION_CONFIG.logLevels.debug,
      `foreground probe started reason=${reason} lastInboundAgoMs=${Date.now() - lastInboundAt} lastHeartbeatAgoMs=${lastHeartbeatAt ? Date.now() - lastHeartbeatAt : "none"}`
    );
    if (
      !sendNow(socket, {
        type: CONNECTION_CONFIG.heartbeatType,
        id,
        sentAt: startedAt,
      })
    ) {
      clearForegroundProbe(socket);
      reconnectNow(`foreground probe send failed: ${reason}`);
    }
  }

  function checkInboundLiveness() {
    if (
      pageUnloading ||
      document.visibilityState === "hidden" ||
      !ws ||
      ws.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    const staleForMs = Date.now() - lastInboundAt;
    if (staleForMs <= CONNECTION_CONFIG.CLIENT_STALE_TIMEOUT_MS) return;
    connectionLog(
      CONNECTION_CONFIG.logLevels.warn,
      `inbound watchdog timed out staleForMs=${staleForMs} thresholdMs=${CONNECTION_CONFIG.CLIENT_STALE_TIMEOUT_MS} lastHeartbeatAgoMs=${lastHeartbeatAt ? Date.now() - lastHeartbeatAt : "none"}`,
      true
    );
    reconnectNow("inbound heartbeat timeout");
  }

  function scheduleReconnect() {
    if (pageUnloading || document.visibilityState === "hidden") {
      connectionLog(
        CONNECTION_CONFIG.logLevels.debug,
        `reconnect deferred pageUnloading=${pageUnloading} visibility=${document.visibilityState}`
      );
      return;
    }
    if (reconnectTimer) return;
    const delay =
      reconnectDelaysMs[
        Math.min(reconnectAttempt, reconnectDelaysMs.length - 1)
      ];
    reconnectAttempt += 1;
    connectionLog(
      CONNECTION_CONFIG.logLevels.debug,
      `reconnect scheduled delayMs=${delay} attempt=${reconnectAttempt}`
    );
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, delay);
  }

  function clearReconnectTimer() {
    if (!reconnectTimer) return;
    window.clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  }

  function reconnectNow(reason) {
    clearReconnectTimer();
    clearConnectWatchdog();
    clearForegroundProbe();
    reconnectAttempt = 0;
    connectionLog(
      CONNECTION_CONFIG.logLevels.warn,
      `forcing reconnect reason=${reason} visibility=${document.visibilityState} lastInboundAgoMs=${Date.now() - lastInboundAt}`,
      true
    );
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      const socket = ws;
      ws = undefined;
      try {
        socket.close(1000, reason);
      } catch {
        /* best-effort */
      }
    }
    connect();
  }

  function refreshConnectionOnForeground(forceReconnect, reason) {
    if (
      pageUnloading ||
      document.visibilityState === "hidden" ||
      connectionBannerShown
    ) {
      return;
    }

    const now = Date.now();
    if (now - lastForegroundRefreshAt < foregroundRefreshDebounceMs) {
      return;
    }
    lastForegroundRefreshAt = now;

    if (!ws || ws.readyState === WebSocket.CLOSED) {
      reconnectAttempt = 0;
      connect();
      return;
    }

    if (ws.readyState === WebSocket.CONNECTING) {
      if (forceReconnect) {
        reconnectNow(`foreground revalidate: ${reason}`);
      }
      return;
    }

    if (ws.readyState === WebSocket.CLOSING) {
      if (forceReconnect) {
        reconnectNow(`foreground revalidate: ${reason}`);
      }
      return;
    }

    if (forceReconnect) {
      reconnectNow(`foreground revalidate: ${reason}`);
      return;
    }

    startForegroundProbe(reason);
  }

  function isSocketActive() {
    return (
      ws &&
      (ws.readyState === WebSocket.CONNECTING ||
        ws.readyState === WebSocket.OPEN)
    );
  }

  function connect() {
    if (pageUnloading || isSocketActive() || connectionBannerShown) return;
    readySentForSocket = false;
    lastSentReadyPreferredViewAddress = undefined;
    // Track whether THIS socket instance ever reached OPEN. Closed without ever
    // opening counts as a connection failure (cert rejection, server unreachable).
    let socketOpened = false;
    const attemptStartedAt = Date.now();
    connectingSince ??= attemptStartedAt;
    markConnecting();
    const socket = new WebSocket(getWebSocketUrl());
    ws = socket;
    connectionLog(
      CONNECTION_CONFIG.logLevels.debug,
      `connect started attempt=${reconnectAttempt + 1} visibility=${document.visibilityState}`
    );

    // iOS Safari can leave a WebSocket stuck in CONNECTING indefinitely — the
    // server sees a brief connect/close but the browser fires neither open nor
    // close. Abandon a socket still CONNECTING after its allowance and force a
    // fresh connect so queued READY can actually reach the server.
    clearConnectWatchdog();
    const timeoutMs = connectTimeoutMs();
    connectWatchdogTimer = window.setTimeout(() => {
      connectWatchdogTimer = undefined;
      if (ws !== socket || socket.readyState !== WebSocket.CONNECTING) return;
      ws = undefined;
      connectTimeouts += 1;
      connectionLog(
        CONNECTION_CONFIG.logLevels.warn,
        `connect watchdog abandoned socket stuck in CONNECTING timeoutMs=${timeoutMs} timeouts=${connectTimeouts}`,
        true
      );
      try {
        socket.close();
      } catch {
        /* best-effort */
      }
      connect();
    }, timeoutMs);

    socket.addEventListener("open", () => {
      clearConnectWatchdog();
      socketOpened = true;
      const openedAt = Date.now();
      const connectSummary =
        `connectMs=${openedAt - attemptStartedAt} ` +
        `totalConnectMs=${openedAt - connectingSince} timeouts=${connectTimeouts}`;
      connectTimeouts = 0;
      connectingSince = undefined;
      setTransportState(CONNECTION_CONFIG.transportStates.CONNECTED);
      consecutiveConnectFailures = 0;
      hideConnectionErrorBanner();
      reconnectAttempt = 0;
      lastInboundAt = Date.now();
      const hasQueuedReady = pendingOutbound.some(isReadyMessage);
      // Register this WebSocket with the extension immediately. Any replay this
      // triggers is buffered below until React posts its own READY, so no state
      // is delivered before useInboundMessageRouter has installed its listener.
      if (!hasQueuedReady) {
        sendReadyIfNeeded(socket);
      }
      flushOutbound();
      connectionLog(
        CONNECTION_CONFIG.logLevels.info,
        `socket opened pageLoad=${PAGE_LOAD_ID} visibility=${document.visibilityState} ${connectSummary}`
      );
    });

    socket.addEventListener("message", handleInboundMessage);

    // Reconnect without reloading the page while the document is alive. Safari
    // can fire WebSocket close during refresh/page cache teardown; reconnecting
    // from that stale document creates short-lived sockets that never send READY.
    socket.addEventListener("close", (event) => {
      const wasCurrentSocket = ws === socket;
      if (wasCurrentSocket) {
        clearConnectWatchdog();
        ws = undefined;
        markConnecting();
      }
      clearForegroundProbe(socket);
      connectionLog(
        CONNECTION_CONFIG.logLevels.warn,
        `socket closed code=${event.code ?? "unknown"} reason=${event.reason || "none"} opened=${socketOpened} current=${wasCurrentSocket} visibility=${document.visibilityState} lastInboundAgoMs=${Date.now() - lastInboundAt}`,
        true
      );
      // A deliberately abandoned socket can close after its replacement is
      // already connecting. Its late close must not cancel that socket's
      // watchdog, increment failure counters, or schedule a duplicate reconnect.
      if (!wasCurrentSocket) return;
      if (!socketOpened) {
        // During an expected server restart (e.g. Rebuild All & Reload) don't
        // count failures toward the banner threshold — the server will be down
        // for the duration of the rebuild + VS Code reload (20-60+ seconds).
        const duringExpectedRestart = Date.now() < serverRestartExpectedUntil;
        if (!duringExpectedRestart) {
          consecutiveConnectFailures++;
          if (consecutiveConnectFailures >= MAX_CONNECT_FAILURES) {
            connectionBannerShown = true;
            clearReconnectTimer();
            // Close any socket that the watchdog's synchronous connect() may have
            // already created before this close event fired.
            if (ws && ws.readyState !== WebSocket.CLOSED) {
              try {
                ws.close();
              } catch {
                /* best-effort */
              }
              ws = undefined;
            }
            setTransportState(CONNECTION_CONFIG.transportStates.FAILED);
            showConnectionErrorBanner();
            return;
          }
        }
      }
      scheduleReconnect();
    });

    socket.addEventListener("error", () => {
      connectionLog(
        CONNECTION_CONFIG.logLevels.warn,
        `socket error opened=${socketOpened} current=${ws === socket} visibility=${document.visibilityState}`,
        true
      );
      try {
        socket.close();
      } catch {
        /* already closing */
      }
    });
  }

  function showConnectionErrorBanner() {
    const certUrl = location.protocol + "//" + location.host + "/cert";
    const html =
      "<strong>Cannot connect to ctrlyoke server.</strong> " +
      "The server may be offline, or the certificate is not trusted.<br>" +
      "<strong>iOS Safari fix (requires iOS 18.2+):</strong> " +
      '<a href="' +
      certUrl +
      '" style="color:#fca5a5;text-decoration:underline">Download certificate</a>' +
      ", then: (1) install via <em>Settings → General → VPN &amp; Device Management</em>" +
      ", (2) go to <em>Settings → General → About → Certificate Trust Settings</em>" +
      " and toggle on <em>Enable Full Trust For Root Certificates</em>." +
      ' &nbsp;<a href="#" id="cy-conn-retry" style="color:#fca5a5;text-decoration:underline">Retry</a>';

    function appendBanner() {
      if (document.getElementById("cy-conn-error")) return;
      const div = document.createElement("div");
      div.id = "cy-conn-error";
      div.setAttribute(
        "style",
        "position:fixed;top:0;left:0;right:0;z-index:99999;" +
          "background:#7f1d1d;color:#fef2f2;" +
          "padding:10px 16px;font-size:13px;line-height:1.7;text-align:center;" +
          "font-family:system-ui,-apple-system,sans-serif;"
      );
      div.innerHTML = html;
      const retryLink = div.querySelector("#cy-conn-retry");
      if (retryLink) {
        retryLink.addEventListener("click", function (e) {
          e.preventDefault();
          connectionBannerShown = false;
          consecutiveConnectFailures = 0;
          reconnectAttempt = 0;
          var el = document.getElementById("cy-conn-error");
          if (el) el.remove();
          connect();
        });
      }
      (document.body || document.documentElement).appendChild(div);
    }

    if (document.body) {
      appendBanner();
    } else {
      document.addEventListener("DOMContentLoaded", appendBanner, {
        once: true,
      });
    }
  }

  function hideConnectionErrorBanner() {
    var el = document.getElementById("cy-conn-error");
    if (el) el.remove();
    connectionBannerShown = false;
  }

  function pauseForPageExit() {
    pageUnloading = true;
    clearReconnectTimer();
    clearForegroundProbe();
    connectionLog(
      CONNECTION_CONFIG.logLevels.debug,
      `page exit visibility=${document.visibilityState}`
    );
    if (ws) {
      try {
        ws.close(1001, "page unloading");
      } catch {
        /* already closing */
      }
    }
  }

  function resumeAfterPageShow() {
    markPageResumed();
    pageUnloading = false;
    const hiddenDuration = hiddenAtMs ? Date.now() - hiddenAtMs : 0;
    hiddenAtMs = undefined;
    connectionLog(
      CONNECTION_CONFIG.logLevels.debug,
      `pageshow hiddenDurationMs=${hiddenDuration} socketState=${ws?.readyState ?? "none"}`
    );
    refreshConnectionOnForeground(
      hiddenDuration >= CONNECTION_CONFIG.BACKGROUND_REVALIDATE_MS,
      "pageshow"
    );
  }

  window.addEventListener("pagehide", pauseForPageExit);
  window.addEventListener("pageshow", resumeAfterPageShow);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAtMs = Date.now();
      clearReconnectTimer();
      clearForegroundProbe();
      connectionLog(
        CONNECTION_CONFIG.logLevels.debug,
        `visibility hidden socketState=${ws?.readyState ?? "none"}`
      );
      return;
    }
    markPageResumed();
    pageUnloading = false;
    const hiddenDuration = hiddenAtMs ? Date.now() - hiddenAtMs : 0;
    hiddenAtMs = undefined;
    connectionLog(
      CONNECTION_CONFIG.logLevels.debug,
      `visibility visible hiddenDurationMs=${hiddenDuration} socketState=${ws?.readyState ?? "none"} lastInboundAgoMs=${Date.now() - lastInboundAt}`
    );
    refreshConnectionOnForeground(
      hiddenDuration >= CONNECTION_CONFIG.BACKGROUND_REVALIDATE_MS,
      "visibilitychange"
    );
  });
  window.addEventListener("focus", () => {
    refreshConnectionOnForeground(false, "focus");
  });
  window.addEventListener("online", () => {
    connectionLog(
      CONNECTION_CONFIG.logLevels.info,
      `network online socketState=${ws?.readyState ?? "none"}`
    );
    refreshConnectionOnForeground(false, "online");
  });
  window.addEventListener("offline", () => {
    connectionLog(
      CONNECTION_CONFIG.logLevels.warn,
      `network offline socketState=${ws?.readyState ?? "none"}`
    );
  });

  // Called by React's DEV_RESTARTING handler when a full rebuild + window reload
  // is about to happen. Suppresses the consecutive-failure counter so the shim
  // keeps retrying for the full duration instead of showing the error banner.
  window.__cyExpectServerRestart = function (durationMs) {
    serverRestartExpectedUntil = Date.now() + durationMs;
    // If the banner is already visible from a previous failure burst, hide it
    // and resume retrying — the server may come back during this window.
    if (connectionBannerShown) {
      connectionBannerShown = false;
      consecutiveConnectFailures = 0;
      hideConnectionErrorBanner();
      connect();
    }
  };

  window.setInterval(
    checkInboundLiveness,
    CONNECTION_CONFIG.CLIENT_WATCHDOG_INTERVAL_MS
  );
  // Queued in pendingOutbound (no socket yet), so it reaches the server with the
  // first socket's open, as the classification of this page load.
  connectionLog(startupLog.level, startupLog.message);
  connect();

  window.__ctrlyokeStandalone = true;

  window.vscodeApi = {
    postMessage(msg) {
      if (isReadyMessage(msg)) {
        reactReady = true;
        lastReadyMessage = msg;
        queueMicrotask(flushInbound);
        const duplicateReady =
          readySentForSocket &&
          JSON.stringify(msg.preferredViewAddress) ===
            lastSentReadyPreferredViewAddress;
        if (duplicateReady) return;
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        sendNow(ws, msg);
        return;
      }
      // Anything posted while the socket is down is DROPPED, never queued.
      // pendingOutbound is flushed the instant a socket opens, which is exactly
      // when the extension host has just restarted — so queuing user commands
      // here replayed a pre-outage "Re-run"/"Resume" click into a freshly
      // started extension and launched a workflow with no user action at all.
      // Only the READY handshake may wait for a socket (React posts it before
      // the first socket opens); connection diagnostics queue themselves via
      // connectionLog(). The reconnect replays full state anyway, so a dropped
      // command leaves the client consistent rather than silently stale.
      if (isReadyMessage(msg)) {
        pendingOutbound.push(msg);
        return;
      }
      connectionLog(
        CONNECTION_CONFIG.logLevels.warn,
        `dropped outbound message while disconnected type=${msg && msg.type}`,
        true
      );
    },
    getState() {
      return _state;
    },
    setState(s) {
      _state = { ...s, storageVersion: STORAGE_VERSION };
      writeJson(STATE_KEY, _state);
      writeJson(LAST_STATE_KEY, _state);
    },
  };
})();
