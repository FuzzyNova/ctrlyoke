import { isEditableElementFocused } from "@utils/domFocus";
import { WebviewLog } from "@utils/logger";
import { isInstalledWebApp, isIosDevice } from "@utils/platform";

/** Height of the page's top strip that iOS has put under the status bar. */
export const STATUS_BAR_OVERLAP_CSS_VAR = "--status-bar-overlap";
export const STATUS_BAR_HEIGHT_STORAGE_KEY = "ctrlyoke-ios-status-bar-height";

const MIN_STATUS_BAR_PX = 20;
const MAX_STATUS_BAR_PX = 70;
/** Tallest current iPhone status bar, used until the real one is measured. */
const FALLBACK_STATUS_BAR_PX = 62;
/** iOS can resize the web view after the resume events, without a new event. */
const RESUME_SETTLE_MS = 500;

function isStatusBarHeight(px: number): boolean {
  return px >= MIN_STATUS_BAR_PX && px <= MAX_STATUS_BAR_PX;
}

function readStoredHeight(): number {
  try {
    return Number(localStorage.getItem(STATUS_BAR_HEIGHT_STORAGE_KEY));
  } catch {
    return 0;
  }
}

function storeHeight(px: number): void {
  try {
    localStorage.setItem(STATUS_BAR_HEIGHT_STORAGE_KEY, String(px));
  } catch {
    // Best effort: the fallback height still clears the status bar.
  }
}

function safeAreaTopPx(): number {
  return (
    parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--safe-area-top"
      )
    ) || 0
  );
}

/**
 * Keeps the dashboard below the status bar in the installed iOS app.
 *
 * iOS normally starts the web view below the status bar, but reopening the app
 * can leave it covering the whole screen until the app is killed, with the
 * header underneath the status bar and blurred. Page height equal to the
 * screen height is what identifies that state. `env(safe-area-inset-top)`
 * can't: depending on the iOS version it is 0 while the page is under the bar,
 * or non-zero while it isn't. The status bar height is therefore measured
 * while the layout is healthy and remembered for when it isn't.
 *
 * Returns a cleanup function.
 */
export function installStatusBarOverlap(): () => void {
  if (!isIosDevice() || !isInstalledWebApp()) return () => {};

  const root = document.documentElement;
  let overlap = 0;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  const update = () => {
    const pageHeight = Math.max(window.innerHeight, root.clientHeight);
    // `screen` keeps its portrait size when an iPhone rotates, and landscape
    // has no status bar. An iPad window narrower than the screen is skipped too.
    const fillsScreenWidth = window.innerWidth === window.screen.width;
    const gap = window.screen.height - pageHeight;

    let next = 0;
    if (fillsScreenWidth && gap <= 0) {
      const stored = readStoredHeight();
      const inset = safeAreaTopPx();
      next = [stored, inset].find(isStatusBarHeight) ?? FALLBACK_STATUS_BAR_PX;
    } else if (isEditableElementFocused()) {
      // The keyboard may be what shortened the page, so this proves nothing.
      return;
    } else if (fillsScreenWidth && isStatusBarHeight(gap)) {
      storeHeight(gap);
    }

    if (next === overlap) return;
    overlap = next;
    root.style.setProperty(STATUS_BAR_OVERLAP_CSS_VAR, `${next}px`);
    WebviewLog.info(
      `[StatusBarOverlap] overlap=${next} page=${window.innerWidth}x${pageHeight} ` +
        `screen=${window.screen.width}x${window.screen.height} safeAreaTop=${safeAreaTopPx()}`
    );
  };

  const updateAndSettle = () => {
    update();
    clearTimeout(settleTimer);
    settleTimer = setTimeout(update, RESUME_SETTLE_MS);
  };

  const targets: [EventTarget | null, string][] = [
    [window, "resize"],
    [window, "orientationchange"],
    [window, "pageshow"],
    [window.visualViewport, "resize"],
    [document, "visibilitychange"],
    [document, "focusout"],
  ];
  for (const [target, type] of targets) {
    target?.addEventListener(type, updateAndSettle);
  }
  updateAndSettle();

  return () => {
    clearTimeout(settleTimer);
    for (const [target, type] of targets) {
      target?.removeEventListener(type, updateAndSettle);
    }
    root.style.removeProperty(STATUS_BAR_OVERLAP_CSS_VAR);
  };
}
