import React, { useRef } from "react";
import { DropdownPortal } from "@components/shared/DropdownPortal";
import { useClickOutside } from "@hooks/useClickOutside";
import { useAnchoredPopupPosition } from "@hooks/useAnchoredPopupPosition";
import { usePickerShortcutRequest } from "@hooks/usePickerShortcutRequest";
import { useUiStore } from "@store/uiStore";
import {
  QUICK_PICKER_TARGETS,
  QUICK_PICKER_TARGET_LABELS,
  type PickerShortcutTarget,
  type QuickPickerTarget,
} from "@root/types/DashboardConstants";
import { withPickerShortcutHint } from "@utils/platform";
import { ScopeToggle, type ScopeToggleOption } from "../shared/ScopeToggle";
import { Icon } from "../shared/Icon";

/**
 * Marks a footer button whose icon grows on a touchscreen (globals.css):
 * the quick pickers, the Properties toggle, and the action buttons.
 */
export const FOOTER_ICON_BUTTON_CLASS = "cy-footer-icon-btn";

const TARGET_ICONS: Readonly<Record<QuickPickerTarget, string>> = {
  [QUICK_PICKER_TARGETS.PROMPT]: "codicon-edit",
  [QUICK_PICKER_TARGETS.WORKFLOW]: "codicon-list-tree",
};

const TARGET_OPTIONS: readonly [
  ScopeToggleOption<QuickPickerTarget>,
  ScopeToggleOption<QuickPickerTarget>,
] = [
  {
    value: QUICK_PICKER_TARGETS.PROMPT,
    label: QUICK_PICKER_TARGET_LABELS[QUICK_PICKER_TARGETS.PROMPT],
    icon: TARGET_ICONS[QUICK_PICKER_TARGETS.PROMPT],
    title: "Change this prompt only",
  },
  {
    value: QUICK_PICKER_TARGETS.WORKFLOW,
    label: QUICK_PICKER_TARGET_LABELS[QUICK_PICKER_TARGETS.WORKFLOW],
    icon: TARGET_ICONS[QUICK_PICKER_TARGETS.WORKFLOW],
    title: "Change the default for every prompt in this workflow",
  },
];

interface FooterQuickPickerProps {
  /** Icon-only mode (narrow, < 380px) */
  isNarrow: boolean;
  /** Show value label alongside icon (wide, >= 560px) */
  showLabel: boolean;
  /** Icon to display — a codicon element or any React node (e.g. HarnessIcon) */
  icon: React.ReactNode;
  /** Text shown next to icon in wide mode — the current override value or "Inherit" */
  valueLabel: string;
  /** Optional compact badge shown after valueLabel in wide mode only (e.g. a usage percentage). */
  badgeLabel?: string;
  /** Whether the value is an override (not default) — used for active styling */
  isOverride: boolean;
  /**
   * Whether the value shown comes from the workflow (no prompt override, but a
   * workflow value is set). Gets a subtler active style and a `W` badge, so
   * inherited workflow configuration doesn't read as a prompt override.
   */
  isWorkflowValue?: boolean;
  /** Whether this picker's popup is currently open */
  isOpen: boolean;
  /** Toggle open/close */
  onToggle: () => void;
  /** Close this picker */
  onClose: () => void;
  /** Popup content */
  children: React.ReactNode;
  /** Accessible label for the trigger button */
  title: string;
  /** Optional heading shown in the popup title bar */
  heading?: string;
  /**
   * The scope the popup edits, named in the title bar. With
   * `onTargetChange` it is a Prompt/Workflow segmented control; without, a
   * fixed label.
   */
  target?: QuickPickerTarget;
  onTargetChange?: (target: QuickPickerTarget) => void;
  /**
   * Text shown between the title bar and the picker content (e.g. a one-time
   * hint). It wraps at the popup's width instead of widening it.
   */
  notice?: React.ReactNode;
  /** Optional min-width for the popup panel (default: 200px) */
  popupMinWidth?: string;
  /** Optional max-width for the popup panel */
  popupMaxWidth?: string;
  /** When true, button and popup are disabled (CLI watch mode) */
  disabled?: boolean;
  disabledReason?: string;
  /**
   * The Alt+Shift picker shortcut for this picker. Its press opens the popup;
   * the select inside it (given the same target) then claims the request.
   */
  shortcutTarget?: PickerShortcutTarget;
}

/**
 * FooterQuickPicker — generic trigger button + upward popup shell.
 *
 * The popup is rendered via a portal at document.body with position:fixed so
 * it escapes any overflow:hidden ancestors and is never clipped.
 *
 * Used by HarnessQuickPicker, ModelQuickPicker, AgentQuickPicker, and
 * SkillsQuickPicker to provide quick inline access to prompt properties
 * directly from the EditorFooter without opening PromptPropertiesDrawer.
 */
export const FooterQuickPicker: React.FC<FooterQuickPickerProps> = ({
  isNarrow,
  showLabel,
  icon,
  valueLabel,
  badgeLabel,
  isOverride,
  isWorkflowValue = false,
  isOpen,
  onToggle,
  onClose,
  children,
  title,
  heading,
  target,
  onTargetChange,
  notice,
  popupMinWidth = "200px",
  popupMaxWidth,
  disabled = false,
  disabledReason,
  shortcutTarget,
}) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  usePickerShortcutRequest(
    shortcutTarget ? [shortcutTarget] : undefined,
    (request) => {
      if (disabled) {
        useUiStore.getState().clearPickerShortcutRequest(request.nonce);
      } else if (!isOpen) {
        onToggle();
      }
    }
  );
  const buttonTitle = withPickerShortcutHint(title, shortcutTarget);

  const [popupPos] = useAnchoredPopupPosition(
    buttonRef,
    isOpen,
    "top",
    popupMinWidth,
    popupMaxWidth
  );

  useClickOutside([buttonRef, popupRef], isOpen, onClose);

  const showWorkflowBadge = !isOverride && isWorkflowValue;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={disabled ? undefined : onToggle}
        disabled={disabled}
        title={disabled ? (disabledReason ?? title) : buttonTitle}
        aria-label={title}
        className={`${FOOTER_ICON_BUTTON_CLASS} px-2 py-1 text-xs rounded-sm flex items-center gap-1 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
          isOverride || isOpen
            ? "bg-btn-secondary-bg text-btn-secondary-fg cy-dropdown-row-selected"
            : "hover:bg-list-hover-bg text-foreground cy-dropdown-row"
        }`}
      >
        <span className="relative flex items-center">
          {icon}
          {showWorkflowBadge && (
            <span
              data-testid="footer-picker-workflow-badge"
              aria-hidden="true"
              className="absolute -right-1.5 -top-1 text-[8px] leading-none font-semibold text-focus-border"
            >
              W
            </span>
          )}
        </span>
        {!isNarrow && showLabel && (
          <span
            className={`max-w-[80px] truncate ${
              isOverride
                ? "text-focus-border font-medium"
                : showWorkflowBadge
                  ? "text-foreground"
                  : "text-description-fg"
            }`}
          >
            {valueLabel}
          </span>
        )}
        {!isNarrow && showLabel && badgeLabel && (
          <span className="text-xxs text-description-fg opacity-80">
            {badgeLabel}
          </span>
        )}
      </button>

      <DropdownPortal
        ref={popupRef}
        isOpen={isOpen && !disabled}
        popupPos={popupPos}
      >
        {heading && (
          <div className="flex items-center gap-2 px-3 py-2 border-b border-dropdown-border bg-editor-bg shrink-0">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
              {heading}
            </h3>
            {target && (
              <div className="ml-auto flex items-center gap-1">
                {target && onTargetChange && (
                  <ScopeToggle
                    value={target}
                    onChange={onTargetChange}
                    options={TARGET_OPTIONS}
                    ariaLabel={`${heading} scope`}
                  />
                )}
                {target && !onTargetChange && (
                  <span
                    className="flex items-center gap-1 text-xxs text-description-fg"
                    title={
                      TARGET_OPTIONS.find((o) => o.value === target)?.title
                    }
                  >
                    <Icon name={TARGET_ICONS[target]} />
                    {QUICK_PICKER_TARGET_LABELS[target]}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
        {notice && (
          // The popup sizes to its content, so a long notice would stretch it
          // to one line. Zero width plus a full min-width keeps the notice out
          // of that measurement and wraps it at the width the list sets.
          <div
            role="note"
            className="w-0 min-w-full px-3 py-2 text-xxs whitespace-normal text-description-fg border-b border-dropdown-border"
          >
            {notice}
          </div>
        )}
        {children}
      </DropdownPortal>
    </>
  );
};
