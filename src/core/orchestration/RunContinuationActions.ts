/** What a caller asks `RunContinuationService.validateContinuationTarget` to allow. */
export const RUN_CONTINUATION_ACTIONS = {
  APPEND: "append",
  CONTINUE: "continue",
  EDIT: "edit",
} as const;

export type RunContinuationAction =
  (typeof RUN_CONTINUATION_ACTIONS)[keyof typeof RUN_CONTINUATION_ACTIONS];
