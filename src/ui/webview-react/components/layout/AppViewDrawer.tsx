import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import {
  KEYBOARD_KEYS,
  SELECT_ALL_SCOPE_ATTRIBUTE,
  SELECT_ALL_SCOPES,
} from "@root/types/DashboardConstants";
import { useTransientAppView } from "@hooks/useExclusiveAppViews";
import { useIsMobile } from "@hooks/useMediaQuery";
import { useUiStore } from "@store/uiStore";
import { isDrawerSlideTransitionEnd } from "@utils/drawerTransition";
import { ExitButton } from "../shared/ExitButton";
import { Icon } from "../shared/Icon";

/** Matches the drawer's `duration-200` slide, plus a frame of slack. */
const EXIT_FALLBACK_MS = 220;

const useAppViewHostStore = create<{ host: HTMLElement | null }>(() => ({
  host: null,
}));

/**
 * Where an {@link AppViewDrawer} renders: App places it beside Global Settings
 * and History Search, inside the area below the header that they slide over.
 * `display: contents` gives it no box of its own, so a drawer's
 * `absolute inset-0` resolves against that same area.
 */
export function AppViewHost() {
  const register = useCallback((node: HTMLDivElement | null) => {
    useAppViewHostStore.setState({ host: node });
  }, []);
  return <div ref={register} className="contents" />;
}

interface AppViewDrawerProps {
  /**
   * False slides the drawer back up; `onExited` runs once it is out of view.
   * Every close the drawer itself offers (its close button, Escape, another
   * app view opening) goes through `onRequestClose`, so the owner flips this.
   */
  open: boolean;
  onRequestClose: () => void;
  onExited: () => void;
  title: string;
  icon: string;
  /** Shown after the title, in the header row. */
  subtitle?: React.ReactNode;
  /** Controls placed before the close button. */
  headerActions?: React.ReactNode;
  closeLabel: string;
  footer?: React.ReactNode;
  bodyRef?: React.Ref<HTMLDivElement>;
  bodyClassName?: string;
  children: React.ReactNode;
}

/**
 * A drawer for a view opened from inside the dashboard's content (such as a
 * changes dialog) that should open the way Global Settings and History Search
 * do: sliding down from under the header, which stays visible above it, over
 * the content and the narrow layout's bottom bar.
 *
 * It portals to {@link AppViewHost}, so the view can be owned by whichever
 * component opens it. Without a host (a component rendered on its own in a
 * test) it renders in place.
 *
 * Desktop focus mode is a full-window overlay that hides the header and the
 * host's area, so while it is on the drawer covers the whole window above it
 * instead, and focus mode stays on beneath it. The narrow layout's focus mode
 * hides the chrome in place, leaving the host's area as the whole screen, so
 * it needs no exception.
 */
export const AppViewDrawer: React.FC<AppViewDrawerProps> = ({
  open,
  onRequestClose,
  onExited,
  title,
  icon,
  subtitle,
  headerActions,
  closeLabel,
  footer,
  bodyRef,
  bodyClassName = "",
  children,
}) => {
  const host = useAppViewHostStore((s) => s.host);
  const isMobile = useIsMobile();
  const overFocusMode = useUiStore((s) => s.focusModeOpen) && !isMobile;
  const titleId = useId();
  const drawerRef = useRef<HTMLDivElement>(null);
  // Mounts off-screen above its slot and slides in once that is painted.
  const [isSlidIn, setIsSlidIn] = useState(false);
  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;
  const exitedRef = useRef(false);
  const finishExit = useCallback(() => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    onExitedRef.current();
  }, []);

  useTransientAppView(onRequestClose);

  useEffect(() => {
    if (!open) {
      setIsSlidIn(false);
      return;
    }
    // Two frames, so the off-screen position is painted before the flip to
    // translate-y-0; otherwise the browser coalesces both and it pops in.
    let innerFrame = 0;
    const outerFrame = window.requestAnimationFrame(() => {
      innerFrame = window.requestAnimationFrame(() => setIsSlidIn(true));
    });
    return () => {
      window.cancelAnimationFrame(outerFrame);
      window.cancelAnimationFrame(innerFrame);
    };
  }, [open]);

  // transitionend is the normal exit; the timer covers a transition that
  // never runs (reduced motion, a hidden tab, a test environment).
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(finishExit, EXIT_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [finishExit, open]);

  useEffect(() => {
    drawerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== KEYBOARD_KEYS.ESCAPE) return;
      event.preventDefault();
      onRequestClose();
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [onRequestClose, open]);

  const drawer = (
    <div
      ref={drawerRef}
      role="dialog"
      data-app-view-drawer={open ? "open" : undefined}
      aria-labelledby={titleId}
      aria-hidden={!open}
      tabIndex={-1}
      {...{ [SELECT_ALL_SCOPE_ATTRIBUTE]: SELECT_ALL_SCOPES.CONTENTS }}
      className={`${overFocusMode ? "fixed inset-0 pt-status-bar-overlap z-modal" : "absolute inset-0 z-drawer"} flex flex-col bg-editor-bg border-t border-panel-border outline-hidden
        transition-transform duration-200 ease-out
        ${isSlidIn ? "translate-y-0" : "-translate-y-full pointer-events-none"}`}
      onTransitionEnd={(event) => {
        if (isDrawerSlideTransitionEnd(event) && !open) {
          finishExit();
        }
      }}
    >
      <div className="cy-panel-header justify-between gap-2 px-2">
        <div className="flex min-w-0 items-center gap-1 text-description-fg">
          <Icon name={icon} className="shrink-0" />
          <h2
            id={titleId}
            className="ml-0.5 shrink-0 text-sm font-semibold uppercase tracking-wide"
          >
            {title}
          </h2>
          {subtitle && (
            <span className="ml-2 min-w-0 truncate text-xs">{subtitle}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {headerActions}
          <ExitButton
            onClick={onRequestClose}
            title={closeLabel}
            aria-label={closeLabel}
          />
        </div>
      </div>

      <div
        ref={bodyRef}
        className={`min-h-0 flex-1 overflow-y-auto overflow-x-hidden ${bodyClassName} text-foreground`}
      >
        {children}
      </div>

      {footer && (
        <div className="shrink-0 flex items-center justify-end gap-1 overflow-x-auto px-2 py-3 border-t border-panel-border bg-panel-bg sm:gap-3 sm:px-6">
          {footer}
        </div>
      )}
      {overFocusMode && <div className="safe-area-spacer" aria-hidden="true" />}
    </div>
  );

  if (overFocusMode) return createPortal(drawer, document.body);
  return host ? createPortal(drawer, host) : drawer;
};
