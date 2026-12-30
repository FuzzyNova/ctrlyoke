import { announceStepResponse } from "@hooks/useOutputAnnouncer";
import React, { useCallback } from "react";
import { useUiStore } from "@store/uiStore";
import { workflowViewAddressKey } from "@utils/viewAddress";
import {
  getTargetKey,
  type OutputMessageTarget,
} from "@utils/outputProjection";
import {
  OUTPUT_STEP_HEADING_LEVEL,
  describeStepHeading,
  type StepHeadingState,
} from "@utils/outputAccessibility";
import { Icon } from "../shared/Icon";
import { LiveDot } from "../shared/LiveDot";
import { StepHeaderPinButton } from "./StepHeaderPinButton";

const SHELL_WORKFLOW_ID = "_shell";

// Every step header (prompt, script, condition script and workflow step) is
// this one layout, so they all read as the same kind of row and share one
// fixed height. The band shares `output-step-header-bg` with the parallel-group
// header and has no border: with one on every step the stream read as a stack
// of cards. That token is a foreground tint, so the band survives high-contrast
// themes, which paint every surface the same color.
//
// Nothing wraps. Within the title only the step name and the harness/model
// label can shrink, each truncating with an ellipsis (the title's tooltip has
// the full text); the change button in the actions steps down from `View N` to
// `N` to its icon instead (`PromptChangesButton`).
// The row is a two-track grid, not flex, to settle which of the two gives way
// first. Flex shrinks the title and the actions in proportion to their
// widths, so a long step name starved the short change label down to its icon
// while the name still had ~180px. A `minmax(0, max-content)` title track
// and an `auto` actions track keep the change label whole until the step
// name is nearly gone.
// `estimateCliHeaderHeight` (and `STEP_HEADER_VERTICAL_CHROME` there) relies
// on the fixed height.
const STEP_HEADER_ROW_CLASS =
  "font-semibold mb-(--spacing-sm) text-foreground px-(--spacing-sm) py-(--spacing-xs) rounded-sm bg-output-step-header-bg text-(length:--cy-output-font-size-sm) grid min-w-0 grid-cols-[minmax(0,max-content)_auto] items-center justify-between gap-x-(--spacing-sm) whitespace-nowrap";
const STEP_HEADER_TITLE_CLASS =
  "flex min-w-0 items-center gap-x-1 overflow-hidden";
/** The step label (`⌨ Step 2`): never shrinks, so the step stays identifiable. */
// Label and name are both full foreground: the separators already set them
// apart, and descriptionForeground on the tinted band read as low contrast.
const STEP_HEADER_LABEL_CLASS = "inline-flex shrink-0 items-center gap-1";
/** The step name: the first thing to give way, with an ellipsis. */
const STEP_HEADER_NAME_CLASS = "min-w-0 truncate";
const STEP_HEADER_FIXED_ITEM_CLASS = "shrink-0";

/** Every part of the header in one string, for the title's tooltip. */
function formatStepHeaderTooltip(parts: {
  label: string;
  name?: string;
  executionBadge?: string;
  harnessModel?: string;
}): string {
  return [parts.label, parts.name, parts.executionBadge, parts.harnessModel]
    .filter(Boolean)
    .join(" · ");
}

/** The ` · ` between header parts; decorative, so hidden from readers. */
const StepHeaderSeparator: React.FC = () => (
  <span
    aria-hidden="true"
    className={`whitespace-pre font-normal text-description-fg ${STEP_HEADER_FIXED_ITEM_CLASS}`}
  >
    {" · "}
  </span>
);

export interface StepHeaderLayoutProps {
  /** The step whose output the eye button hides. */
  target: OutputMessageTarget;
  /** Set for an attempt header when its step has multiple attempts. */
  attemptKey?: string;
  presentAttemptKeys?: readonly string[];
  /** The output section's narrow tier: no harness/model label. */
  narrowLayout?: boolean;
  /** Codicon naming the step kind (prompt, script, condition, workflow). */
  icon: string;
  /** Plain step label for the tooltip and heading name ("Step 3", "End condition"). */
  label: string;
  /** What is drawn for the label, e.g. with find highlights; `label` otherwise. */
  labelContent?: React.ReactNode;
  name?: string;
  nameContent?: React.ReactNode;
  /** "Run 2 · Retry 1", "Attempt 2". */
  executionBadge?: string;
  /** Draws the pulsing dot that marks the step still producing output. */
  isLive?: boolean;
  harnessShortName?: string;
  harnessDisplayName?: string;
  modelLabel?: string;
  headingState: StepHeadingState;
  isStickyCopy?: boolean;
  /** The change viewer button, when the step has changes. */
  changesButton?: React.ReactNode;
  /** An action after the pin, e.g. a workflow step's drill-in chevron. */
  trailingAction?: React.ReactNode;
}

/** One step header line: identity on the left, actions on the right. */
export const StepHeaderLayout: React.FC<StepHeaderLayoutProps> = ({
  target,
  attemptKey,
  presentAttemptKeys,
  narrowLayout,
  icon,
  label,
  labelContent,
  name,
  nameContent,
  executionBadge,
  isLive,
  harnessShortName,
  harnessDisplayName,
  modelLabel,
  headingState,
  isStickyCopy,
  changesButton,
  trailingAction,
}) => {
  const displayedViewAddress = useUiStore(
    (state) => state.displayedViewAddress
  );
  const toggleHiddenOutputTarget = useUiStore(
    (state) => state.toggleHiddenOutputTarget
  );
  const setOutputAttemptHidden = useUiStore(
    (state) => state.setOutputAttemptHidden
  );
  const workflowKey = displayedViewAddress
    ? workflowViewAddressKey(displayedViewAddress)
    : SHELL_WORKFLOW_ID;
  const targetKey = getTargetKey(target);
  const handleHide = useCallback(() => {
    if (attemptKey && presentAttemptKeys) {
      setOutputAttemptHidden(
        workflowKey,
        targetKey,
        attemptKey,
        presentAttemptKeys,
        true
      );
    } else {
      toggleHiddenOutputTarget(workflowKey, targetKey);
    }
  }, [
    attemptKey,
    presentAttemptKeys,
    setOutputAttemptHidden,
    targetKey,
    toggleHiddenOutputTarget,
    workflowKey,
  ]);
  const hideLabel = attemptKey
    ? "Hide this attempt"
    : "Hide output for this step";

  const harnessModelLabel = [harnessShortName, modelLabel]
    .filter(Boolean)
    .join(" · ");
  const trimmedName = name?.trim() || undefined;
  // The title is the step's heading for screen-reader navigation; its visible
  // text (icons, separators) reads poorly, so it gets a plain name.
  const headingProps: React.HTMLAttributes<HTMLSpanElement> = isStickyCopy
    ? {}
    : {
        role: "heading",
        "aria-level": OUTPUT_STEP_HEADING_LEVEL,
        "aria-label": describeStepHeading({
          label,
          name: trimmedName,
          executionBadge,
          harness: harnessDisplayName,
          state: headingState,
        }),
      };

  return (
    <div className={STEP_HEADER_ROW_CLASS}>
      <span
        className={STEP_HEADER_TITLE_CLASS}
        title={formatStepHeaderTooltip({
          label,
          name: trimmedName,
          executionBadge,
          harnessModel: harnessModelLabel,
        })}
        {...headingProps}
      >
        <span className={STEP_HEADER_LABEL_CLASS}>
          <Icon name={icon} />
          <span>{labelContent ?? label}</span>
        </span>
        {/* A bare pulsing dot right after the step label: the run banner
            already says the run is live, so this only marks which step is
            still producing output and must not take title room from the step
            name. The heading's aria-label carries the running state. */}
        {isLive && (
          <LiveDot
            aria-hidden="true"
            title="Streaming"
            data-testid="cli-header-streaming-indicator"
            className={STEP_HEADER_FIXED_ITEM_CLASS}
          />
        )}
        {trimmedName && (
          <>
            <StepHeaderSeparator />
            <span className={STEP_HEADER_NAME_CLASS}>
              {nameContent ?? trimmedName}
            </span>
          </>
        )}
        {executionBadge && (
          <>
            <StepHeaderSeparator />
            <span
              className={`font-normal text-description-fg ${STEP_HEADER_FIXED_ITEM_CLASS}`}
            >
              {executionBadge}
            </span>
          </>
        )}
        {/* Shrinks alongside the step name, the model truncating; a narrow
            pane has no room for it at all and leaves it to the tooltip. */}
        {harnessModelLabel && !narrowLayout && (
          <span
            className="flex min-w-0 items-center overflow-hidden text-description-fg font-normal"
            title={harnessModelLabel}
            data-testid="cli-header-harness-model"
          >
            <StepHeaderSeparator />
            {harnessShortName && (
              <span className="shrink-0">{harnessShortName}</span>
            )}
            {harnessShortName && modelLabel && <StepHeaderSeparator />}
            {modelLabel && (
              <span className="min-w-0 truncate">{modelLabel}</span>
            )}
          </span>
        )}
      </span>
      {/* The pin (or a trailing drill-in) always ends the line. When the
          title and the actions can't share it at full width, the change
          button steps down to a shorter label; hide, pin and the trailing
          action never shrink. */}
      <div className="flex min-w-0 items-center justify-end gap-x-2 font-normal">
        {changesButton}
        {/* For screen-reader users: reads this step's response without
            stepping through each of its events. Visually hidden. */}
        {!isStickyCopy && (
          <button
            type="button"
            className="sr-only"
            onClick={() => announceStepResponse(target)}
          >
            Read response, {label}
          </button>
        )}
        <span className="inline-flex shrink-0 items-center gap-x-2">
          <button
            type="button"
            onClick={handleHide}
            style={{ touchAction: "manipulation" }}
            title={hideLabel}
            aria-label={hideLabel}
            className="inline-flex min-w-0 max-w-full items-center gap-1 text-description-fg hover:text-foreground transition-colors"
          >
            <Icon name="eye-closed" className="shrink-0" />
          </button>
          <StepHeaderPinButton />
          {trailingAction}
        </span>
      </div>
    </div>
  );
};
