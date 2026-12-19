import React from "react";
import { STEP_STATUS } from "../../types/messages";
import type { HarnessId, StepStatus } from "../../types/messages";
import type { RetryState, CliOutput } from "../../store/workflowStore";
import type { StepDetails } from "./WorkflowStepItem";
import { HarnessIcon } from "@components/shared/HarnessIcon";
import { Icon } from "../shared/Icon";
import { CopyButton } from "../shared/CopyButton";
import { formatRetryDenominator } from "../../../../utils/LimitUtils";
import { formatClockDuration } from "../../utils/time";
import { stepReasoningEffortLabel } from "../../utils/stepReasoningEffortLabel";

/**
 * A single prompt-level property override to display in the overrides row.
 * label: short display text (e.g. "resume", "ec: my-script.js", "ctx: all")
 * title: optional full tooltip text for truncated/abbreviated values
 */
export interface StepOverrideChip {
  label: string;
  title?: string;
  icon?: string;
}

interface StepDetailRowsProps {
  status: StepStatus;
  /** Harness ID for the icon shown before the harness label */
  harnessId?: HarnessId;
  harnessLabel?: string;
  harnessIsDefault?: boolean;
  modelLabel?: string;
  modelIsDefault?: boolean;
  retryState?: RetryState;
  latestOutput?: CliOutput | null;
  details?: StepDetails;
  isSelected?: boolean;
  runtimeMeta?: {
    sessionId?: string;
    elapsed?: number;
    /** The effort level requested; null or absent means the harness default. */
    reasoningEffort?: string | null;
    /** The effort the harness reported it ran at, where it reports one. */
    effectiveReasoningEffort?: string;
  };
  /** Prompt-level property overrides to display as compact chips */
  overrides?: StepOverrideChip[];
  /** Formatted attempt token total (e.g. "14.2k"), shown alongside duration/session ID regardless of compaction state */
  attemptTotalLabel?: string;
}

/** One property-override chip, as every step row renders it. */
export const OverrideChip: React.FC<{
  chip: StepOverrideChip;
  className?: string;
}> = ({ chip, className = "opacity-90" }) => (
  <span
    className={`inline-flex items-center px-1 rounded-sm bg-badge-bg text-badge-fg ${className}`}
    title={chip.title ?? chip.label}
  >
    {chip.icon && <Icon name={chip.icon} className="mr-0.5" />}
    {chip.label}
  </span>
);

/**
 * A step's muted `a · b · c` metadata line, wrapping at narrow widths. Null
 * parts are skipped, so callers can list every candidate in reading order.
 */
export const StepMetaRow: React.FC<{
  parts: React.ReactNode[];
  isSelected?: boolean;
}> = ({ parts, isSelected = false }) => (
  <div
    className={`mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xxs opacity-75 ${isSelected ? "text-list-active-fg" : "text-description-fg"}`}
  >
    {parts.filter(Boolean).map((part, i) => (
      <React.Fragment key={i}>
        {i > 0 && <span className="opacity-40">·</span>}
        {part}
      </React.Fragment>
    ))}
  </div>
);

/**
 * StepDetailRows - Shared secondary metadata rows for prompt display.
 *
 * Renders harness/model info, retry state, compact stats (context %, session ID,
 * duration), end condition result, status message, and property overrides.
 * Used by both PromptStep and FinalStepFooter so future additions automatically
 * appear in both places.
 */
export const StepDetailRows: React.FC<StepDetailRowsProps> = ({
  status,
  harnessId,
  harnessLabel,
  harnessIsDefault,
  modelLabel,
  modelIsDefault,
  retryState,
  latestOutput,
  details,
  isSelected = false,
  runtimeMeta,
  overrides,
  attemptTotalLabel,
}) => {
  const showCompactStats =
    status === STEP_STATUS.COMPLETED ||
    status === STEP_STATUS.FAILED ||
    status === STEP_STATUS.CANCELLED;
  const durationSeconds =
    details?.duration ?? latestOutput?.elapsed ?? runtimeMeta?.elapsed;
  const sessionId =
    latestOutput?.structured?.metadata?.sessionId ?? runtimeMeta?.sessionId;
  const effortLabel = stepReasoningEffortLabel(
    runtimeMeta?.reasoningEffort,
    runtimeMeta?.effectiveReasoningEffort
  );

  return (
    <>
      {/* Harness / model metadata — shares a line when there's room; the
          model (with its separator) wraps to its own line instead of
          truncating when the row is too narrow to fit both. */}
      {(harnessLabel || modelLabel || effortLabel) && (
        <div
          className={`mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xxs opacity-75 ${isSelected ? "text-list-active-fg" : "text-description-fg"}`}
        >
          {harnessLabel && (
            <span
              className="inline-flex min-w-0 max-w-full items-center gap-1"
              title={
                harnessIsDefault ? `${harnessLabel} (default)` : harnessLabel
              }
            >
              {harnessId && (
                <HarnessIcon
                  harnessId={harnessId}
                  size={12}
                  className="opacity-90 shrink-0"
                />
              )}
              <span className="truncate">
                {harnessLabel}
                {harnessIsDefault && (
                  <span className="opacity-60"> (default)</span>
                )}
              </span>
            </span>
          )}
          {modelLabel && (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1">
              {harnessLabel && <span className="shrink-0 opacity-40">·</span>}
              <span
                className="truncate"
                title={modelIsDefault ? `${modelLabel} (default)` : modelLabel}
              >
                {modelLabel}
                {modelIsDefault && (
                  <span className="opacity-60"> (default)</span>
                )}
              </span>
            </span>
          )}
          {effortLabel && (
            <span
              className="inline-flex min-w-0 max-w-full items-center gap-1"
              data-testid="step-effort"
            >
              {(harnessLabel || modelLabel) && (
                <span className="shrink-0 opacity-40">·</span>
              )}
              <span className="truncate" title={effortLabel}>
                {effortLabel}
              </span>
            </span>
          )}
        </div>
      )}

      {/* Retry indicator */}
      {retryState && retryState.currentRetry > 0 && (
        <div className="mt-1 pl-5 flex items-center gap-1.5 text-xs font-semibold text-warning-fg">
          <Icon name="refresh" className="text-xs" />
          <span>
            Retry {retryState.currentRetry} of{" "}
            {formatRetryDenominator(retryState.maxRetries)}
          </span>
        </div>
      )}

      {/* Compact stats — for terminal prompts: [duration] [token total] [sessionId {copy}], wrapping like the overrides row at narrow widths */}
      {showCompactStats &&
        (sessionId || durationSeconds !== undefined || attemptTotalLabel) && (
          <StepMetaRow
            isSelected={isSelected}
            parts={[
              durationSeconds !== undefined ? (
                <span key="dur" title="Step duration">
                  {formatClockDuration(durationSeconds * 1000)}
                </span>
              ) : null,
              attemptTotalLabel ? (
                <span key="tokens">{attemptTotalLabel} tks</span>
              ) : null,
              sessionId ? (
                <span
                  key="session"
                  className="inline-flex items-center gap-0.5"
                >
                  <span>{sessionId.slice(-6)}</span>
                  <CopyButton text={sessionId} label="Copy session ID" />
                </span>
              ) : null,
            ]}
          />
        )}

      {/* End condition result */}
      {details?.endConditionResult && (
        <div
          className={`mt-1 pl-5 flex items-center gap-1.5 text-xs ${isSelected ? "text-list-active-fg" : "text-description-fg"}`}
        >
          <span>End condition:</span>
          {details.endConditionResult.skipped ? (
            <Icon name="debug-step-over" className="text-indicator-running" />
          ) : details.endConditionResult.passed ? (
            <Icon name="pass" className="text-indicator-success" />
          ) : (
            <Icon name="error" className="text-indicator-error" />
          )}
          {details.endConditionResult.skipped && <span>Skipped</span>}
          {details.endConditionResult.message && (
            <span className="truncate">
              {details.endConditionResult.message}
            </span>
          )}
        </div>
      )}

      {/* Status message */}
      {details?.message && (
        <div
          className={`mt-1 pl-5 text-xs italic ${isSelected ? "text-list-active-fg" : "text-description-fg"}`}
        >
          {details.message}
        </div>
      )}

      {/* Property overrides — compact chips for prompt-level overrides */}
      {overrides && overrides.length > 0 && (
        <div
          className={`mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xxs opacity-75 ${isSelected ? "text-list-active-fg" : "text-description-fg"}`}
        >
          {overrides.map((override, i) => (
            <OverrideChip key={i} chip={override} />
          ))}
        </div>
      )}
    </>
  );
};
