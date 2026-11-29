import React, { useMemo, useRef } from "react";
import { useUiStore } from "../../store/uiStore";
import { useDropdownPortalPosition } from "@hooks/useDropdownPortalPosition";
import { useClickOutside } from "@hooks/useClickOutside";
import { constrainPopupToViewport } from "@utils/dropdownUtils";
import { getStepKindIconClass } from "@utils/status";
import { CustomSelect, DropdownPortal } from "../shared";
import { Icon } from "../shared/Icon";
import {
  FOOTER_PICKERS,
  STEP_EDITOR_MODE_LABELS,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import type { WorkflowStepType } from "@root/types/CtrlYokeTypes";

const POPUP_MIN_WIDTH = 240;

/** The picker's step types, in display order. */
const STEP_TYPE_ORDER: readonly WorkflowStepType[] = [
  STEP_TYPES.PROMPT,
  STEP_TYPES.SCRIPT,
  STEP_TYPES.WORKFLOW,
];

const STEP_TYPE_SELECT_OPTIONS = STEP_TYPE_ORDER.map((type) => ({
  value: type,
  label: STEP_EDITOR_MODE_LABELS[type].label,
  description: STEP_EDITOR_MODE_LABELS[type].description,
  icon: getStepKindIconClass(type),
}));

function isStepTypeOption(value: string): value is WorkflowStepType {
  return STEP_TYPE_ORDER.some((type) => type === value);
}

interface StepTypePickerProps {
  value: WorkflowStepType;
  onChange: (value: WorkflowStepType) => void;
  disabled?: boolean;
  /** Show the type's name beside its icon (wide headers only). */
  showLabel?: boolean;
}

/**
 * StepTypePicker — the editor header's step-type control: the current type's
 * icon (and, on a wide header, its name) opening a list of every type. A
 * dropdown rather than a segmented switch so the header's width does not grow
 * with each step type added.
 *
 * Shares `footerOpenPicker` with the header's other popups so opening one
 * closes the rest, and the dropdown-portal primitives so the list opens
 * downward from the header like `ExecutionModeQuickPicker`'s.
 */
export const StepTypePicker: React.FC<StepTypePickerProps> = ({
  value,
  onChange,
  disabled = false,
  showLabel = false,
}) => {
  const footerOpenPicker = useUiStore((s) => s.footerOpenPicker);
  const setFooterOpenPicker = useUiStore((s) => s.setFooterOpenPicker);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  const isOpen = footerOpenPicker === FOOTER_PICKERS.STEP_TYPE;
  const { label, title } = STEP_EDITOR_MODE_LABELS[value];

  const rawPosition = useDropdownPortalPosition(buttonRef, isOpen, "300px");
  const popupPos = useMemo(() => {
    if (!rawPosition) return null;
    const constrained = constrainPopupToViewport({
      left: rawPosition.left,
      minWidth: POPUP_MIN_WIDTH,
      preferredWidth: POPUP_MIN_WIDTH,
    });
    return {
      ...rawPosition,
      left: constrained.left,
      width: undefined,
      minWidth: constrained.minWidth,
      maxWidth: constrained.maxWidth,
    };
  }, [rawPosition]);

  const close = () => setFooterOpenPicker(null);
  useClickOutside([buttonRef, popupRef], isOpen, close);

  const toggle = () =>
    setFooterOpenPicker(isOpen ? null : FOOTER_PICKERS.STEP_TYPE);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={disabled ? undefined : toggle}
        disabled={disabled}
        title={`${title}\nClick to change the step type`}
        aria-label={`Step type: ${label}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        className="icon-btn shrink-0 gap-1 h-[22px] mx-1 px-1 text-xs cursor-pointer disabled:cursor-not-allowed"
      >
        <Icon name={getStepKindIconClass(value)} className="text-sm" />
        {showLabel && <span>{label}</span>}
        <Icon name="chevron-down" className="text-xxs" />
      </button>

      {isOpen && !disabled && (
        <DropdownPortal isOpen={isOpen} popupPos={popupPos} ref={popupRef}>
          <div className="flex items-center px-3 py-2 border-b border-dropdown-border bg-editor-bg shrink-0">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
              Step Type
            </h3>
          </div>
          <CustomSelect
            value={value}
            onChange={(next) => {
              if (isStepTypeOption(next)) onChange(next);
              close();
            }}
            onRequestClose={() => {
              close();
              buttonRef.current?.focus();
            }}
            options={STEP_TYPE_SELECT_OPTIONS}
            dropdownMaxHeight="300px"
            inline={true}
          />
        </DropdownPortal>
      )}
    </>
  );
};
