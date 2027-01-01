import type { OutputMessageTarget } from "./outputProjection";

export interface OutputNavigationOptions {
  behavior?: ScrollBehavior;
  align?: "start" | "center" | "end";
  revealActiveFindMatch?: boolean;
  /**
   * Height covered at the top of the pane by what is pinned there. A
   * start-aligned row lands just below it.
   */
  topInsetPx?: number;
}

export interface OutputNavigationController {
  scrollToRowIndex: (
    rowIndex: number,
    options?: OutputNavigationOptions
  ) => void;
  scrollToTarget: (
    target: OutputMessageTarget,
    options?: OutputNavigationOptions
  ) => void;
  scrollToAttempt: (
    target: OutputMessageTarget,
    attempt: { runIndex: number; attemptIndex: number },
    options?: OutputNavigationOptions
  ) => void;
  getTargetScrollFraction: (target: OutputMessageTarget) => number | null;
  /** Whether a navigation is still settling on its row. */
  isNavigationPending: () => boolean;
}

let activeOutputNavigationController: OutputNavigationController | null = null;

export function setActiveOutputNavigationController(
  controller: OutputNavigationController | null
): void {
  activeOutputNavigationController = controller;
}

export function getActiveOutputNavigationController(): OutputNavigationController | null {
  return activeOutputNavigationController;
}
