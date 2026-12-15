/**
 * Beat labels the hero capture records and its composition cuts on. Shared so
 * a renamed beat breaks the typecheck instead of the render.
 */

/** The opening take: one conversation with Claude Code. */
export const CONVERSATION_TAKE = "conversation";

export const CONVERSATION_BEATS = {
  /** The lines being selected in the workspace viewer. */
  CODE: "code",
  SELECT_START: "select-start",
  SELECT_END: "select-end",
  MENU: "menu",
  ADD_SELECTION: "add-selection",
  CLOSE_VIEWER: "close-viewer",
  /** The prompt editor, framed while the prompt is written. */
  EDITOR: "editor",
  PASTE: "paste",
  /** The prompt is written; the token estimate has caught up. */
  WRITTEN: "written",
  SEND: "send",
  OUTPUT: "output",
  /** The first turn has finished. */
  ANSWERED: "answered",
  FOLLOW_UP: "follow-up",
  SEND_FOLLOW_UP: "send-follow-up",
  /** The follow-up (the commit) has finished. */
  DONE: "done",
  /** Completion lists the edit cuts on (see lib/typing.ts). */
  open: (ref: ConversationRef) => `open-${ref}`,
  pick: (ref: ConversationRef) => `pick-${ref}`,
} as const;

/** The references the prompt completes, in typing order. */
export const CONVERSATION_REFS = ["tests"] as const;
export type ConversationRef = (typeof CONVERSATION_REFS)[number];

/** The closing take: the six-harness workflow. */
export const HERO_TAKE = "run";

export const HERO_BEATS = {
  RUN: "run",
  OUTPUT: "output",
  /** `step-<n>` marks when step n starts (1-based; step 1 starts at RUN). */
  step: (number: number) => `step-${number}`,
  DONE: "done",
  MINIMAP: "minimap",
  /** Hovering, then clicking, a step's minimap marker. */
  peek: (step: string) => `peek-${step}`,
  jump: (step: string) => `jump-${step}`,
} as const;

export const HERO_STEP_COUNT = 6;
/** The steps the clip jumps back to through the minimap, in order. */
export const HERO_JUMPS = ["implement"] as const;
