import React, { useId, useState, useRef } from "react";
import { useDropdownPortalPosition } from "@hooks/useDropdownPortalPosition";
import { useClickOutside } from "@hooks/useClickOutside";
import { useHideableOptions } from "@hooks/useHideableOptions";
import { usePickerListbox } from "@hooks/usePickerListbox";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";
import {
  INHERIT_DEFAULT_OPTION,
  KEYBOARD_KEYS,
  type PickerShortcutTarget,
} from "@root/types/DashboardConstants";
import { withPickerShortcutHint } from "@utils/platform";
import { DropdownPortal } from "./DropdownPortal";
import { DropdownHiddenToggle } from "./DropdownHiddenToggle";
import {
  DROPDOWN_GROUP_HEADER_CLASS,
  DROPDOWN_OPTION_CONTENT_CLASS,
  dropdownOptionRowClass,
  groupDropdownOptions,
} from "@utils/dropdownUtils";
import {
  dropdownBorderClass,
  dropdownWarningClass,
  dropdownWarningIcon,
  type ValidationSeverity,
} from "@utils/dropdownValidation";
import { useFieldDisabled } from "./ReadOnlyFields";
import { Icon } from "./Icon";
import {
  EDIT_WORKFLOW_VALUE_TITLE,
  InheritEditButton,
} from "./InheritEditButton";
import { useSettingRowInheritance } from "./SettingRowInheritanceContext";
import type { SelectOption as SharedSelectOption } from "@root/types/SelectOption";
import {
  schemaAriaLabel,
  schemaOptionTitle,
  schemaTitle,
} from "@utils/schemaPropertyLabels";

interface CustomSelectOption extends SharedSelectOption {
  /** Optional className override for the description text (defaults to muted). */
  descriptionClassName?: string;
  /** Codicon shown before the label in the open list. */
  icon?: string;
}

export type { SelectOption } from "@root/types/SelectOption";

/**
 * Optional props that enable the per-item hide/show feature.
 * When `namespace` is not provided the component renders exactly as before.
 */
export interface HideableProps {
  /** Enables the hide feature. Omit to render exactly as before. */
  namespace?: string;
  /** Hidden values for this namespace — read from uiStore at the call site. */
  hiddenValues?: string[];
  /** Called when the user clicks the eye-closed (hide) button on a visible row. */
  onHideOption?: (value: string) => void;
  /** Called when the user clicks the eye (unhide) button on a hidden row. */
  onUnhideOption?: (value: string) => void;
  /**
   * Values that never get a hide button (sentinel / structural options).
   * Defaults to ["default", ""] when omitted.
   */
  nonHideableValues?: string[];
}

interface CustomSelectProps extends HideableProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: CustomSelectOption[];
  disabled?: boolean;
  className?: string;
  triggerAriaLabel?: string;
  ariaRequired?: boolean;
  onBlur?: () => void;
  triggerTitle?: string;
  /** Schema property represented by this select. */
  schemaPath?: string;
  /** Max height of the open dropdown panel. Defaults to "60vh". */
  dropdownMaxHeight?: string;
  /** When true, renders the list inline without a trigger button. Used in FooterQuickPicker. */
  inline?: boolean;
  /** Validation message for a value unavailable in the current workspace. */
  warning?: string;
  /**
   * How `warning` is painted. Defaults to the soft yellow treatment; pass
   * "error" for a combination that cannot run at all (see
   * dev/implemented/DROPDOWN_VALIDATION_STYLING_PLAN.md).
   */
  warningSeverity?: ValidationSeverity;
  /** Id of the message that explains the warning to assistive technology. */
  warningId?: string;
  /** The Alt/Alt+Shift picker shortcut that opens this select. */
  shortcutTarget?: PickerShortcutTarget;
  /** Inline mode: close the host popup (Escape/Tab from the keyboard). */
  onRequestClose?: () => void;
  /**
   * Trigger text while `value` matches no option, e.g. "+ Add value" for a
   * select that acts on a choice and then resets to "".
   */
  placeholder?: string;
  /** Codicon shown before the trigger's label. */
  triggerIcon?: string;
  /** The trigger button, for callers that focus or open the select. */
  triggerRef?: React.Ref<HTMLButtonElement>;
  /** Id of a caller-rendered message that describes the trigger. */
  ariaDescribedBy?: string;
  /**
   * Shows a pencil on the Inherit row that closes the list and calls this,
   * to lead the user to the workflow's own value. Omit for no pencil.
   */
  onEditInherited?: () => void;
  /** Tooltip for that pencil. Defaults to "Edit workflow value". */
  editInheritedTitle?: string;
}

const DEFAULT_NON_HIDEABLE = ["default", ""];

/**
 * Custom styled select dropdown that matches the VS Code theme.
 * Replaces native <select> elements whose browser-rendered popup cannot be
 * themed with CSS custom properties.
 *
 * The popup is rendered via a portal at document.body with position:fixed so
 * it escapes any overflow:hidden ancestors and is never clipped.
 *
 * When `namespace` is supplied, each row gains a hover-only eye-closed button
 * that lets users hide individual options. Hidden options are collected in a
 * collapsible "Show hidden" footer section at the bottom of the open dropdown.
 */
export const CustomSelect: React.FC<CustomSelectProps> = ({
  id,
  value,
  onChange,
  options,
  disabled: disabledProp = false,
  className = "",
  triggerAriaLabel,
  ariaRequired,
  onBlur,
  triggerTitle,
  schemaPath,
  namespace,
  hiddenValues = [],
  onHideOption,
  onUnhideOption,
  nonHideableValues,
  dropdownMaxHeight = "60vh",
  inline = false,
  warning,
  warningSeverity,
  warningId,
  shortcutTarget,
  onRequestClose,
  placeholder,
  triggerIcon,
  triggerRef,
  ariaDescribedBy,
  onEditInherited,
  editInheritedTitle = EDIT_WORKFLOW_VALUE_TITLE,
}) => {
  const disabled = useFieldDisabled(disabledProp);
  const [isOpen, setIsOpen] = useState(false);
  const reactId = useId();
  const listboxId = id
    ? `${id}-listbox`
    : `custom-select-listbox-${reactId.replace(/:/g, "")}`;
  const [showHidden, setShowHidden] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const inheritance = useSettingRowInheritance();
  const inheriting = inheritance?.inheriting === true;

  const nonHideable = nonHideableValues ?? DEFAULT_NON_HIDEABLE;

  const selectedOption = options.find((o) => o.value === value);
  const triggerLabel =
    triggerAriaLabel ?? selectedOption?.label ?? placeholder ?? value;
  const optionSchemaPath = (option: CustomSelectOption) =>
    option.schemaPath ?? schemaPath;
  const optionTitle = (option: CustomSelectOption) => {
    const path = optionSchemaPath(option);
    if (!schemaPath || !path) {
      return schemaOptionTitle(
        option.label,
        option.description,
        undefined,
        undefined,
        option.tooltipDetail
      );
    }
    return schemaOptionTitle(
      option.label,
      option.description,
      path,
      option.pseudo ?? option.value,
      option.tooltipDetail
    );
  };
  const optionAriaLabel = (option: CustomSelectOption) => {
    const path = optionSchemaPath(option);
    if (!schemaPath || !path) return undefined;
    return schemaAriaLabel(option.label, path, option.pseudo ?? option.value);
  };

  // Split options into visible and hidden lists
  const {
    hideEnabled,
    visible: visibleOptions,
    hidden: hiddenOptions,
  } = useHideableOptions(options, (o) => o.value, hiddenValues, namespace);

  const handleSelect = (optValue: string) => {
    onChange(optValue);
    setIsOpen(false);
    setShowHidden(false);
  };

  // Clicking a hidden row label: select AND unhide
  const handleSelectHidden = (optValue: string) => {
    onUnhideOption?.(optValue);
    onChange(optValue);
    setIsOpen(false);
    setShowHidden(false);
  };

  const closeDropdown = () => {
    setIsOpen(false);
    setShowHidden(false);
  };

  const navigation = usePickerListbox({
    shortcutTarget,
    inline,
    isOpen: inline || isOpen,
    onOpen: () => setIsOpen(true),
    disabled,
    options: visibleOptions
      .filter((option) => !option.disabled)
      .map((option) => ({ value: option.value, label: option.label })),
    selectedValue: value,
    onCommit: handleSelect,
    onDismiss: inline ? () => onRequestClose?.() : closeDropdown,
  });
  const activeOptionIndex = visibleOptions.findIndex(
    (option) => option.value === navigation.activeValue
  );

  const handleToggle = () => {
    if (!disabled) {
      setIsOpen((prev) => {
        if (prev) setShowHidden(false); // reset when closing
        return !prev;
      });
    }
  };

  const popupPos = useDropdownPortalPosition(
    buttonRef,
    isOpen,
    dropdownMaxHeight
  );
  useClickOutside([buttonRef, popupRef], isOpen, closeDropdown, !inline);

  const canHide = (option: CustomSelectOption) =>
    hideEnabled &&
    !nonHideable.includes(option.value) &&
    option.value !== value && // never hide the currently-selected value
    !option.disabled;

  // ── Shared parts ─────────────────────────────────────────────────────────
  const renderVisibleOption = (option: CustomSelectOption, index: number) => {
    const isSelected = value === option.value;
    return (
      <div
        key={option.value}
        {...{ [LISTBOX_OPTION_VALUE_ATTRIBUTE]: option.value }}
        className={`group w-full flex items-center focus:outline-hidden border-none ${dropdownOptionRowClass(
          {
            selected: isSelected,
            disabled: option.disabled,
            active: index === activeOptionIndex,
          }
        )}`}
      >
        <button
          type="button"
          onClick={() => !option.disabled && handleSelect(option.value)}
          disabled={option.disabled}
          aria-label={optionAriaLabel(option)}
          title={optionTitle(option)}
          className={`flex-1 min-w-0 ${DROPDOWN_OPTION_CONTENT_CLASS} focus:outline-hidden border-none bg-transparent cursor-inherit disabled:cursor-not-allowed`}
        >
          <span className="flex items-center gap-2 min-w-0">
            {option.icon && <Icon name={option.icon} className="shrink-0" />}
            <span className="flex flex-col min-w-0">
              <span className="truncate">{option.label}</span>
              {option.description && (
                <span
                  className={`text-xxs truncate ${option.descriptionClassName ?? "text-description-fg"}`}
                >
                  {option.description}
                </span>
              )}
            </span>
          </span>
        </button>
        {/* Pencil to the workflow's value: the Inherit row's slot for the hide button */}
        {onEditInherited && option.value === INHERIT_DEFAULT_OPTION && (
          <InheritEditButton
            title={editInheritedTitle}
            onClick={() => {
              closeDropdown();
              if (inline) onRequestClose?.();
              onEditInherited();
            }}
          />
        )}
        {/* Eye-closed hide button — hover-only, excluded on selected/non-hideable/disabled */}
        {canHide(option) && (
          <button
            type="button"
            title="Hide this option"
            aria-label="Hide this option"
            onClick={(e) => {
              e.stopPropagation();
              onHideOption?.(option.value);
            }}
            className="shrink-0 px-1.5 py-1.5 opacity-0 group-hover:opacity-100 focus:opacity-100 text-description-fg hover:text-foreground focus:outline-hidden border-none bg-transparent transition-opacity"
          >
            <Icon name="eye-closed" />
          </button>
        )}
      </div>
    );
  };

  const scrollableList = (
    <div
      ref={navigation.listRef}
      id={listboxId}
      role="listbox"
      tabIndex={-1}
      onKeyDown={navigation.onKeyDown}
      className="overflow-y-auto min-h-0 flex-1 outline-hidden"
    >
      {/* Visible options, with a header above each run of one group */}
      {groupDropdownOptions(visibleOptions).map((segment) =>
        segment.group === undefined ? (
          <React.Fragment key={`ungrouped:${segment.items[0].index}`}>
            {segment.items.map(({ option, index }) =>
              renderVisibleOption(option, index)
            )}
          </React.Fragment>
        ) : (
          <div
            key={`group:${segment.group}:${segment.items[0].index}`}
            role="group"
            aria-label={segment.group}
          >
            <div aria-hidden="true" className={DROPDOWN_GROUP_HEADER_CLASS}>
              {segment.group}
            </div>
            {segment.items.map(({ option, index }) =>
              renderVisibleOption(option, index)
            )}
          </div>
        )
      )}

      {/* Separator + hidden section (inside scroll area) */}
      {hideEnabled && showHidden && hiddenOptions.length > 0 && (
        <>
          <div className="border-t border-dropdown-border my-0" />
          {hiddenOptions.map((option) => (
            <div
              key={option.value}
              className={`group w-full flex items-center ${dropdownOptionRowClass({ hidden: true })}`}
            >
              {/* Eye icon at far left — primary unhide action */}
              <button
                type="button"
                title="Unhide this option"
                aria-label="Unhide this option"
                onClick={(e) => {
                  e.stopPropagation();
                  onUnhideOption?.(option.value);
                }}
                className="shrink-0 px-1.5 py-1.5 text-description-fg hover:text-foreground focus:outline-hidden border-none bg-transparent"
              >
                <Icon name="eye" />
              </button>
              {/* Clicking label: select AND unhide */}
              <button
                type="button"
                onClick={() => handleSelectHidden(option.value)}
                aria-label={optionAriaLabel(option)}
                title={optionTitle(option)}
                className="flex-1 min-w-0 pr-2 py-1.5 text-xs text-left text-description-fg focus:outline-hidden border-none bg-transparent cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  {option.icon && (
                    <Icon name={option.icon} className="shrink-0" />
                  )}
                  <span className="flex flex-col min-w-0">
                    <span className="truncate">{option.label}</span>
                    {option.description && (
                      <span
                        className={`text-xxs truncate ${option.descriptionClassName ?? ""}`}
                      >
                        {option.description}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  );

  const toggleBar = () =>
    hideEnabled ? (
      <DropdownHiddenToggle
        hiddenCount={hiddenOptions.length}
        showHidden={showHidden}
        onToggle={() => setShowHidden((s) => !s)}
      />
    ) : null;

  // ── Inline mode (FooterQuickPicker) ───────────────────────────────────────
  if (inline) {
    return (
      <div className={`flex flex-col flex-1 min-h-0 w-full ${className}`}>
        {scrollableList}
        {toggleBar()}
      </div>
    );
  }

  // ── Trigger + dropdown mode ───────────────────────────────────────────────
  return (
    <div className={`relative inline-block w-full ${className}`}>
      <button
        ref={(node) => {
          buttonRef.current = node;
          if (typeof triggerRef === "function") triggerRef(node);
          else if (triggerRef) triggerRef.current = node;
        }}
        id={id}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        onKeyDown={(event) => {
          // An open list keeps focus on the trigger after a click: Escape
          // closes the list only, not the drawer or modal around it.
          if (isOpen && event.key === KEYBOARD_KEYS.ESCAPE) {
            event.preventDefault();
            event.stopPropagation();
            closeDropdown();
          }
        }}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        onBlur={onBlur}
        aria-label={
          schemaPath
            ? schemaAriaLabel(
                `${triggerLabel}${ariaRequired ? " (required)" : ""}`,
                schemaPath
              )
            : ariaRequired
              ? `${triggerAriaLabel ?? triggerLabel} (required)`
              : triggerAriaLabel
        }
        aria-describedby={
          [ariaDescribedBy, warning ? warningId : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
        title={withPickerShortcutHint(
          schemaPath
            ? schemaTitle(schemaPath, undefined, triggerTitle)
            : triggerTitle,
          shortcutTarget
        )}
        className={`cy-select-trigger cy-dropdown-row ${dropdownBorderClass(
          warning,
          warningSeverity
        )}${inheriting ? " opacity-60" : ""}`}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {triggerIcon && (
            <Icon name={triggerIcon} className="shrink-0 opacity-60" />
          )}
          <span
            className={`truncate${selectedOption || placeholder === undefined ? "" : " text-description-fg"}`}
          >
            {selectedOption?.label ?? placeholder ?? value}
          </span>
        </span>
        <Icon
          name={`chevron-${isOpen ? "up" : "down"}`}
          className="shrink-0 ml-1"
        />
      </button>
      {warning && (
        <span
          id={warningId}
          className={`text-xxs mt-0.5 flex items-start gap-1 ${dropdownWarningClass(
            warning,
            warningSeverity
          )}`}
        >
          <Icon
            name={dropdownWarningIcon(warningSeverity)}
            className="mt-px shrink-0"
          />
          {warning}
        </span>
      )}

      {!disabled && (
        <DropdownPortal isOpen={isOpen} popupPos={popupPos} ref={popupRef}>
          {scrollableList}
          {toggleBar()}
        </DropdownPortal>
      )}
    </div>
  );
};
