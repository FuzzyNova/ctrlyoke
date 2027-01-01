import {
  FINAL_STEP_PHASES,
  KEYBOARD_KEYS,
} from "@root/types/DashboardConstants";
import React, { memo } from "react";
import { type OutputMinimapMarkerGroup } from "@utils/outputMinimapMarkers";
import { getPromptChangeLabelParts } from "@utils/promptUndo";
import { Icon } from "../shared/Icon";
import type { MinimapStep } from "./OutputMinimap";
import { OutputMinimapPopup } from "./OutputMinimapPopup";
import { formatFinalPassPhrase } from "@root/utils/FinalStepLabels";

interface MarkerTone {
  rank: number;
  className: string;
}

/**
 * A step's pill color, ranked so a grouped marker can show its most important
 * member: selection, then mixed undo/redo, then redo-only, then any change.
 */
function getStepMarkerTone(step: MinimapStep): MarkerTone {
  const summary = step.changeSummary;
  const hasUndoable = (summary?.undoable ?? 0) > 0;
  const hasUndone = (summary?.undone ?? 0) > 0;
  if (step.selected) return { rank: 4, className: "text-focus-border" };
  if (hasUndoable && hasUndone)
    return { rank: 3, className: "text-warning-fg" };
  if (hasUndone) return { rank: 2, className: "text-terminal-ansiGreen" };
  if ((summary?.total ?? 0) > 0) return { rank: 1, className: "text-link-fg" };
  return { rank: 0, className: "text-description-fg" };
}

function getGroupMarkerTone(members: readonly MinimapStep[]): MarkerTone {
  return members.reduce<MarkerTone>(
    (best, step) => {
      const tone = getStepMarkerTone(step);
      return tone.rank > best.rank ? tone : best;
    },
    { rank: -1, className: "" }
  );
}

function getStepNoun(step: MinimapStep): string {
  return step.kind === FINAL_STEP_PHASES.FINAL_STEP
    ? formatFinalPassPhrase(step.stepIndex + 1)
    : `step ${step.stepIndex + 1}`;
}

interface MinimapStepPopupRowProps {
  step: MinimapStep;
  /** Grouped rows get their own jump button and tone dot; the marker covers a lone step. */
  inGroup: boolean;
  onStepClick: (step: MinimapStep) => void;
  onStepToggle?: (step: MinimapStep) => void;
  onStepSolo?: (step: MinimapStep) => void;
  onDismissPin: () => void;
}

const MinimapStepPopupRow: React.FC<MinimapStepPopupRowProps> = ({
  step,
  inGroup,
  onStepClick,
  onStepToggle,
  onStepSolo,
  onDismissPin,
}) => {
  const changeAction = step.changeAction;
  const changeLabel = step.changeSummary
    ? getPromptChangeLabelParts(step.changeSummary)
    : null;
  const hideShowLabel = `${step.hidden ? "Show" : "Hide"} ${getStepNoun(step)} output`;

  return (
    <div
      className={`flex flex-col gap-1 ${inGroup && step.hidden ? "opacity-60" : ""}`}
    >
      {/* Title row: step label + hide/show toggle */}
      <div className="flex items-center gap-2">
        {inGroup ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (e.altKey && onStepSolo) {
                onStepSolo(step);
                return;
              }
              onStepClick(step);
            }}
            style={{ touchAction: "manipulation" }}
            aria-label={`Go to ${step.label}`}
            title={step.label}
            className="flex items-center gap-1.5 text-xxs font-semibold text-foreground hover:text-link-fg transition-colors leading-tight focus:outline-hidden focus-visible:underline"
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full bg-current ${getStepMarkerTone(step).className}`}
            />
            {step.label}
          </button>
        ) : (
          <span className="text-xxs font-semibold text-foreground leading-tight">
            {step.label}
          </span>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onStepToggle?.(step);
          }}
          style={{ touchAction: "manipulation" }}
          aria-pressed={step.hidden}
          aria-label={hideShowLabel}
          title={hideShowLabel}
          className="ml-auto flex items-center gap-1 text-xxs text-description-fg hover:text-foreground transition-colors leading-tight focus:outline-hidden"
        >
          <Icon
            name={step.hidden ? "eye-closed" : "eye"}
            className="codicon-sm"
          />
          {step.hidden ? "Show" : "Hide"}
        </button>
      </div>

      {changeAction && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDismissPin();
            changeAction.onTrigger();
          }}
          style={{ touchAction: "manipulation" }}
          title={changeAction.title}
          aria-label={changeAction.label}
          className="flex items-center gap-1 text-xxs text-link-fg hover:text-link-active-fg transition-colors leading-tight focus:outline-hidden"
        >
          <Icon name="diff" />
          {changeLabel && (
            <>
              {changeLabel.main}
              {changeLabel.undone && (
                <span className="text-terminal-ansiGreen">
                  {changeLabel.undone}
                </span>
              )}
            </>
          )}
        </button>
      )}
    </div>
  );
};

interface OutputMinimapMarkerProps {
  group: OutputMinimapMarkerGroup<MinimapStep>;
  /**
   * Measured rail height. While 0 the group is always a lone step and is
   * placed by percentage instead of by `topPx`/`bottomPx`.
   */
  railHeightPx: number;
  isPinned: boolean;
  onTogglePin: (groupKey: string) => void;
  onDismissPin: () => void;
  onStepClick: (step: MinimapStep) => void;
  onStepToggle?: (step: MinimapStep) => void;
  onStepSolo?: (step: MinimapStep) => void;
}

/**
 * One rail marker — a single step's pill, or a fatter, squarer bar standing
 * for every step whose true position falls within it. Hovering, focusing, or
 * pinning it opens a speech-bubble popup with one row per member step.
 */
const OutputMinimapMarkerComponent: React.FC<OutputMinimapMarkerProps> = ({
  group,
  railHeightPx,
  isPinned,
  onTogglePin,
  onDismissPin,
  onStepClick,
  onStepToggle,
  onStepSolo,
}) => {
  const { members } = group;
  const lead = members[0];
  const last = members[members.length - 1];
  const isGroup = members.length > 1;
  const allHidden = members.every((step) => step.hidden);
  const hasHiddenActivity = members.some((step) => step.hasHiddenActivity);
  const toneClass = getGroupMarkerTone(members).className;
  const markerLabel = isGroup
    ? `${members.length} steps: ${lead.label} – ${last.label}`
    : lead.label;

  return (
    // Anchored to the boundary between the pills and diff tracks (not the
    // rail's outer edge), so the marker lands inside the pills track while the
    // popup grows further left, past the rail's left edge on purpose.
    <OutputMinimapPopup
      label={isGroup ? markerLabel : `Step ${lead.label}`}
      className={`right-(--cy-output-minimap-diff-width) ${allHidden ? "opacity-60" : ""}`}
      isGroup={isGroup}
      isPinned={isPinned}
      onDismissPin={onDismissPin}
      railHeightPx={railHeightPx}
      topPx={group.topPx}
      bottomPx={group.bottomPx}
      scrollFraction={lead.scrollFraction}
      unmeasuredHeightPx={4}
      heading={isGroup ? `${members.length} steps` : undefined}
      rows={members.map((step) => (
        <MinimapStepPopupRow
          key={step.key}
          step={step}
          inGroup={isGroup}
          onStepClick={onStepClick}
          onStepToggle={onStepToggle}
          onStepSolo={onStepSolo}
          onDismissPin={onDismissPin}
        />
      ))}
    >
      {(isOpen) => (
        <>
          {/* Marker — click scrolls to the (first) step and pins the popup */}
          <button
            type="button"
            onClick={(e) => {
              if (e.altKey && onStepSolo && !isGroup) {
                e.preventDefault();
                e.stopPropagation();
                onStepSolo(lead);
                return;
              }
              // Keep the popup pinned for mouse, keyboard, and touch
              // activation; stopping propagation protects it from the
              // document-level dismiss listener.
              e.stopPropagation();
              onStepClick(lead);
              onTogglePin(group.key);
            }}
            onKeyDown={(e) => {
              if (e.key === KEYBOARD_KEYS.ESCAPE) {
                onDismissPin();
              }
            }}
            title={markerLabel}
            aria-label={markerLabel}
            aria-expanded={isOpen}
            tabIndex={0}
            className={`h-full w-(--cy-output-minimap-pills-width) shrink-0 focus:outline-hidden focus-visible:ring-1 focus-visible:ring-focus-border transition-transform duration-100 bg-current ${
              isGroup
                ? "rounded-xs"
                : "rounded-full group-hover:scale-y-150 group-focus-within:scale-y-150"
            } ${toneClass}`}
          />
          {hasHiddenActivity && (
            <span
              data-minimap-hidden-activity
              className="ml-0.5 h-1 w-1 self-center rounded-full bg-output-streaming animate-pulse-streaming"
              aria-hidden="true"
            />
          )}
        </>
      )}
    </OutputMinimapPopup>
  );
};

export const OutputMinimapMarker = memo(OutputMinimapMarkerComponent);
OutputMinimapMarker.displayName = "OutputMinimapMarker";
