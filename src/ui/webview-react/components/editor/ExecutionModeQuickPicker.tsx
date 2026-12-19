import { useOpenWorkflowValue } from "@hooks/useOpenWorkflowValue";
import { DRAWER_PAGES } from "../../types/drawerPages";
import { useIsMobile } from "@hooks/useMediaQuery";
import React, { useMemo, useRef } from "react";
import { useEditorStore } from "../../store/editorStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { useDropdownPortalPosition } from "@hooks/useDropdownPortalPosition";
import { useClickOutside } from "@hooks/useClickOutside";
import { constrainPopupToViewport } from "@utils/dropdownUtils";
import { CustomSelect, DropdownPortal } from "../shared";
import {
  INHERIT_DEFAULT_OPTION,
  FOOTER_PICKERS,
  EXECUTION_MODES,
  EXECUTION_MODE_HELP_TEXT,
  type ExecutionMode,
} from "@root/types/DashboardConstants";
import { Icon } from "../shared/Icon";
import type {
  ContextMenuEntry,
  ContextMenuSubmenu,
} from "../shared/ContextMenu";
import {
  EXECUTION_MODE_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";

const POPUP_MIN_WIDTH = 200;

/** The picker's accessible name, and the menu row standing in for it. */
export const EXECUTION_MODE_PICKER_LABEL = "Prompt Execution Mode";

function executionModeIcon(mode: ExecutionMode): string {
  return mode === EXECUTION_MODES.INTERACTIVE
    ? "codicon-debug-console"
    : "codicon-terminal";
}

/** The edited step's execution mode, its labels and the setter. */
interface ExecutionModeChoice {
  /** The step's own override; undefined while it inherits. */
  override: ExecutionMode | undefined;
  /** `Inherit (Headless)`, naming what the step inherits. */
  inheritLabel: string;
  /** The icon of the mode the step inherits. */
  inheritIcon: string;
  /** The label of the mode in effect: the override, else `inheritLabel`. */
  activeLabel: string;
  icon: string;
  tooltip: string;
  /** Sets an override, or clears it with undefined. */
  select: (mode: ExecutionMode | undefined) => void;
}

/**
 * Single source for the header's execution mode control, drawn either as the
 * picker or as a submenu of the header's … menu at its minimal width.
 */
export function useExecutionModeChoice(): ExecutionModeChoice {
  const { properties, setProperty } = useEditorStore();
  const { getEffectiveExecutionMode } = useSettingsStore();
  const override = properties.executionMode;
  const resolvedMode = getEffectiveExecutionMode();
  const activeMode = override ?? resolvedMode;
  const resolvedLabel =
    EXECUTION_MODE_OPTIONS_META[resolvedMode]?.label ?? resolvedMode;
  const inheritLabel = `Inherit (${resolvedLabel})`;
  const activeLabel =
    override !== undefined
      ? (EXECUTION_MODE_OPTIONS_META[override]?.label ?? override)
      : inheritLabel;
  return {
    override,
    inheritLabel,
    inheritIcon: executionModeIcon(resolvedMode),
    activeLabel,
    icon: executionModeIcon(activeMode),
    tooltip:
      override !== undefined
        ? `Prompt execution mode: ${activeLabel}\n${EXECUTION_MODE_HELP_TEXT}`
        : `Prompt execution mode: ${activeLabel}\n${EXECUTION_MODE_HELP_TEXT}`,
    select: (mode) => setProperty("executionMode", mode),
  };
}

/**
 * The picker as a drill-in submenu: Inherit, then each mode, the current one
 * checked. The row's description names the mode in effect.
 */
export function buildExecutionModeSubmenu(
  choice: ExecutionModeChoice
): ContextMenuSubmenu {
  const modes: ContextMenuEntry[] = Object.values(
    EXECUTION_MODE_OPTIONS_META
  ).map((option) => ({
    label: option.label,
    icon: executionModeIcon(option.value),
    disabled: false,
    checked: choice.override === option.value,
    radio: true,
    onClick: () => choice.select(option.value),
  }));
  return {
    label: EXECUTION_MODE_PICKER_LABEL,
    icon: choice.icon,
    description: choice.activeLabel,
    title: choice.tooltip,
    disabled: false,
    submenu: [
      {
        label: choice.inheritLabel,
        icon: choice.inheritIcon,
        disabled: false,
        checked: choice.override === undefined,
        radio: true,
        onClick: () => choice.select(undefined),
      },
      ...modes,
    ],
  };
}

interface ExecutionModeQuickPickerProps {
  /** When true, button and popup are disabled (CLI watch mode) */
  disabled?: boolean;
}

/**
 * ExecutionModeQuickPicker — header-row control for overriding a step's
 * execution mode (interactive vs. headless), valid for both prompt and
 * script steps.
 *
 * Lives in the EditorSection header (not the EditorFooter) alongside the
 * prompt-file action and git-ignore toggle, so it is styled to match those
 * same-size icon-only `control-button` controls rather than the wider
 * FooterQuickPicker trigger. It reuses the shared dropdown-portal primitives
 * (`useDropdownPortalPosition` + `DropdownPortal` + `useClickOutside`) so the
 * popup opens downward — the header sits at the top of the panel, where the
 * upward-opening FooterQuickPicker popup would render off-screen.
 */
export const ExecutionModeQuickPicker: React.FC<
  ExecutionModeQuickPickerProps
> = ({ disabled = false }) => {
  const choice = useExecutionModeChoice();
  const { footerOpenPicker, setFooterOpenPicker } = useUiStore();

  const buttonRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  const isOpen = footerOpenPicker === FOOTER_PICKERS.EXECUTION_MODE;
  const isMobile = useIsMobile();
  const workflowValueAction = useOpenWorkflowValue(
    DRAWER_PAGES.HARNESS,
    isMobile,
    () => setFooterOpenPicker(null)
  );
  const isOverride = choice.override !== undefined;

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

  useClickOutside([buttonRef, popupRef], isOpen, () =>
    setFooterOpenPicker(null)
  );

  const toggle = () =>
    setFooterOpenPicker(isOpen ? null : FOOTER_PICKERS.EXECUTION_MODE);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={disabled ? undefined : toggle}
        disabled={disabled}
        title={choice.tooltip}
        aria-label={EXECUTION_MODE_PICKER_LABEL}
        aria-pressed={isOverride}
        className={`icon-btn cy-section-header-btn ${
          isOverride
            ? "text-widget-highlight-fg hover:text-widget-highlight-fg-hover"
            : "text-description-fg hover:text-foreground"
        }`}
      >
        <Icon name={choice.icon} className="codicon-lg" />
      </button>

      <DropdownPortal
        isOpen={isOpen && !disabled}
        popupPos={popupPos}
        ref={popupRef}
      >
        <div className="flex items-center px-3 py-2 border-b border-dropdown-border bg-editor-bg shrink-0">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
            Execution Mode
          </h3>
        </div>
        <CustomSelect
          {...workflowValueAction}
          schemaPath="executionMode"
          value={choice.override ?? INHERIT_DEFAULT_OPTION}
          onChange={(v) => {
            choice.select(
              v === INHERIT_DEFAULT_OPTION ? undefined : (v as ExecutionMode)
            );
            setFooterOpenPicker(null);
          }}
          options={[
            {
              value: INHERIT_DEFAULT_OPTION,
              label: choice.inheritLabel,
              pseudo: { omit: true },
            },
            ...toSelectOptions(EXECUTION_MODE_OPTIONS_META, "executionMode"),
          ]}
          dropdownMaxHeight="200px"
          inline={true}
        />
      </DropdownPortal>
    </>
  );
};
