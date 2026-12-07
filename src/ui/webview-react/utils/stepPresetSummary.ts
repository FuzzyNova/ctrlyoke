import { getStepType, type WorkflowStep } from "@root/types/CtrlYokeTypes";
import { STEP_TYPES } from "@root/types/DashboardConstants";

/** Shown for a sub-workflow preset that carries its definition inline. */
export const INLINE_WORKFLOW_SUMMARY = "inline workflow";

/**
 * The first non-blank line of what a step does, for a collapsed preset row:
 * a prompt step's prompt, a script's command (or the condition preset it
 * uses), a sub-workflow's file path or "inline workflow". Empty when the step
 * is unfinished.
 */
export function stepPresetFirstLine(step: WorkflowStep): string {
  const record = step as unknown as Record<string, unknown>;
  const firstLine = (text: unknown): string =>
    typeof text === "string"
      ? (text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) ?? "")
      : "";
  const type = getStepType(step);
  switch (type) {
    case STEP_TYPES.PROMPT:
      return firstLine(record.prompt);
    case STEP_TYPES.SCRIPT:
      return typeof record.use === "string"
        ? `use ${record.use}`
        : firstLine(record.script);
    case STEP_TYPES.WORKFLOW:
      return typeof record.workflow === "string"
        ? record.workflow
        : INLINE_WORKFLOW_SUMMARY;
    default:
      return "";
  }
}
