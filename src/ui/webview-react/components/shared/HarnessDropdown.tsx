import React, { useId, useState, useRef } from "react";
import { useDropdownPortalPosition } from "@hooks/useDropdownPortalPosition";
import { useClickOutside } from "@hooks/useClickOutside";
import { usePickerListbox } from "@hooks/usePickerListbox";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";
import { DropdownPortal } from "./DropdownPortal";
import { DropdownHiddenToggle } from "./DropdownHiddenToggle";
import {
  DROPDOWN_OPTION_CONTENT_CLASS,
  dropdownOptionRowClass,
} from "@utils/dropdownUtils";
import {
  HARNESS_STATUS_STRINGS,
  type HarnessId,
  type HarnessStatusString,
} from "../../types/messages";
import {
  HARNESS_DISPLAY_ORDER,
  INHERIT_DEFAULT_OPTION,
  type PickerShortcutTarget,
} from "@root/types/DashboardConstants";
import { useElementNarrow } from "../../hooks/useElementNarrow";
import { useHarnessDetectionRetry } from "@hooks/useHarnessDetectionRetry";
import { HARNESS_DISPLAY_NAMES } from "@utils/harnessDisplayNames";
import { withPickerShortcutHint } from "@utils/platform";
import { HarnessIcon } from "./HarnessIcon";
import { useHarnessUsageStore } from "@store/harnessUsageStore";
import {
  formatHarnessUsageTooltip,
  getHarnessAvailabilityPhrase,
  getHarnessUsageDisplay,
  isHarnessVersionBelowMinimum,
  type HarnessAvailabilityStatus,
} from "@utils/harnessUsageDisplay";
import { useFieldDisabled } from "./ReadOnlyFields";
import { Icon } from "./Icon";
import {
  EDIT_WORKFLOW_VALUE_TITLE,
  InheritEditButton,
} from "./InheritEditButton";
import {
  schemaAriaLabel,
  schemaOptionTitle,
  schemaTitle,
} from "@utils/schemaPropertyLabels";
import { BULK_MIXED_OPTION } from "@store/editorStore";
import { useUsagePercentDirection } from "@hooks/useUsagePercentDirection";
import type { UsagePercentDirection } from "@root/utils/StatuslineFormat";

export { HARNESS_DISPLAY_NAMES };

// The selected harness can never be hidden (canHide enforces this).
const NON_HIDEABLE: HarnessId[] = [];

// ─── Sub-components ───────────────────────────────────────────────────────────

const STATUS_COLORS: Record<HarnessStatusString, string> = {
  checking: "bg-indicator-running animate-pulse",
  available: "bg-indicator-success",
  unavailable: "bg-indicator-error",
};

/** Available, but older than the minimum supported version. */
const BELOW_MINIMUM_STATUS_COLOR = "bg-severity-warning";

const StatusIndicator: React.FC<{ status: HarnessAvailabilityStatus }> = ({
  status,
}) => (
  <span
    data-harness-status={
      isHarnessVersionBelowMinimum(status) ? "below-minimum" : status.status
    }
    className={`w-2 h-2 rounded-full shrink-0 ${
      isHarnessVersionBelowMinimum(status)
        ? BELOW_MINIMUM_STATUS_COLOR
        : (STATUS_COLORS[status.status] ?? STATUS_COLORS.checking)
    }`}
  />
);

/** Unavailable harnesses can't be picked; one still being checked can. */
function isHarnessSelectable(status: HarnessAvailabilityStatus | undefined) {
  return (
    status?.available !== false ||
    status?.status === HARNESS_STATUS_STRINGS.CHECKING
  );
}

// ─── Harness row ──────────────────────────────────────────────────────────────

interface HarnessRowProps {
  harness: HarnessId;
  schemaPath: string;
  isSelected: boolean;
  /** Keyboard highlight (see usePickerListbox). */
  isActive: boolean;
  isHidden: boolean;
  showStatus: boolean;
  narrow: boolean;
  percentDirection: UsagePercentDirection;
  harnessStatus?: Record<string, HarnessAvailabilityStatus>;
  canHideRow: boolean;
  onSelect: (h: HarnessId) => void;
  onHide?: (h: HarnessId) => void;
  onUnhide?: (h: HarnessId) => void;
}

const HarnessRow: React.FC<HarnessRowProps> = ({
  harness,
  schemaPath,
  isSelected,
  isActive,
  isHidden,
  showStatus,
  narrow,
  percentDirection,
  harnessStatus,
  canHideRow,
  onSelect,
  onHide,
  onUnhide,
}) => {
  const status = harnessStatus?.[harness];
  const isSelectable = isHarnessSelectable(status);
  const name = HARNESS_DISPLAY_NAMES[harness] ?? harness;

  const usageSnapshot = useHarnessUsageStore(
    (s) => s.snapshotsByHarness[harness]
  );
  const usageDisplay = getHarnessUsageDisplay(usageSnapshot, percentDirection);
  const availabilityPhrase = getHarnessAvailabilityPhrase(status);
  const rowTooltip = status
    ? formatHarnessUsageTooltip(usageDisplay, availabilityPhrase)
    : undefined;

  const usageIndicator = showStatus && status && (
    <span className="inline-flex items-center gap-1 shrink-0">
      {!narrow && usageDisplay.percentOnly && (
        <span className="text-xxs text-description-fg">
          {usageDisplay.percentOnly}
        </span>
      )}
      <StatusIndicator status={status} />
    </span>
  );

  if (isHidden) {
    // Dimmed, italic, eye-open on the left to restore
    return (
      <div
        title={rowTooltip}
        className={`group flex items-center ${dropdownOptionRowClass({ hidden: true })}`}
      >
        <button
          type="button"
          title="Unhide this harness"
          aria-label="Unhide this harness"
          onClick={(e) => {
            e.stopPropagation();
            onUnhide?.(harness);
          }}
          className="shrink-0 px-1.5 py-1.5 text-description-fg hover:text-foreground focus:outline-hidden border-none bg-transparent"
        >
          <Icon name="eye" />
        </button>
        <button
          type="button"
          title={schemaOptionTitle(name, rowTooltip, schemaPath, harness)}
          aria-label={schemaAriaLabel(name, schemaPath, harness)}
          onClick={() => onSelect(harness)}
          className="flex-1 min-w-0 pr-2 py-1.5 text-xs text-left text-description-fg focus:outline-hidden border-none bg-transparent cursor-pointer flex items-center gap-1.5"
        >
          <HarnessIcon harnessId={harness} size={13} />
          {name}
        </button>
        {usageIndicator}
      </div>
    );
  }

  return (
    <div
      title={rowTooltip}
      {...{ [LISTBOX_OPTION_VALUE_ATTRIBUTE]: harness }}
      className={`group flex items-center pr-2 gap-1 ${dropdownOptionRowClass({
        selected: isSelected,
        disabled: !isSelectable,
        active: isActive,
      })}`}
    >
      <button
        type="button"
        title={schemaOptionTitle(name, rowTooltip, schemaPath, harness)}
        aria-label={schemaAriaLabel(name, schemaPath, harness)}
        onClick={() => (isSelectable ? onSelect(harness) : undefined)}
        disabled={!isSelectable}
        className={`flex-1 min-w-0 ${DROPDOWN_OPTION_CONTENT_CLASS} focus:outline-hidden border-none bg-transparent disabled:cursor-not-allowed cursor-inherit flex items-center gap-1.5`}
      >
        <HarnessIcon harnessId={harness} size={13} />
        {name}
      </button>
      {usageIndicator}
      <div className="shrink-0 w-4 flex items-center justify-center">
        {/* Reserve a right-edge action slot so status text never shifts on hover. */}
        {canHideRow && (
          <button
            type="button"
            title="Hide this harness"
            aria-label="Hide this harness"
            onClick={(e) => {
              e.stopPropagation();
              onHide?.(harness);
            }}
            className="p-0.5 opacity-0 group-hover:opacity-100 focus:opacity-100 text-description-fg hover:text-foreground focus:outline-hidden border-none bg-transparent transition-opacity"
          >
            <Icon name="eye-closed" />
          </button>
        )}
      </div>
    </div>
  );
};

// ─── Main component ───────────────────────────────────────────────────────────

export interface HarnessDropdownProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  triggerAriaLabel?: string;
  ariaRequired?: boolean;
  onBlur?: () => void;
  triggerTitle?: string;
  /** Schema property represented by this harness selector. */
  schemaPath?: string;
  /** Show a "Default" sentinel option above the groups (for per-prompt overrides). */
  showDefault?: boolean;
  /** Label for the "Default" sentinel option. Defaults to "Default". */
  defaultLabel?: string;
  /** Show availability status dots. Default true. Pass false in PromptPropertiesDrawer. */
  showStatus?: boolean;
  /** Required when showStatus is true. */
  harnessStatus?: Record<string, HarnessAvailabilityStatus>;
  hiddenValues?: string[];
  onHideOption?: (value: string) => void;
  onUnhideOption?: (value: string) => void;
  /**
   * The harness the "Default"/"Inherit" sentinel resolves to. When set, its
   * icon is shown inline within the sentinel label (both in the trigger and
   * the dropdown row) alongside `defaultLabel`'s text.
   */
  defaultHarnessId?: HarnessId;
  /** Max height of the open dropdown panel. Defaults to "60vh". */
  dropdownMaxHeight?: string;
  /** When true, renders the list inline without a trigger button. Used in FooterQuickPicker. */
  inline?: boolean;
  disabled?: boolean;
  /** The Alt/Alt+Shift picker shortcut that opens this dropdown. */
  shortcutTarget?: PickerShortcutTarget;
  /** Inline mode: close the host popup (Escape/Tab from the keyboard). */
  onRequestClose?: () => void;
  /**
   * Shows a pencil on the "Default"/"Inherit" row that closes the list and
   * calls this, to lead the user to the workflow's own value. Needs
   * `showDefault`. Omit for no pencil.
   */
  onEditInherited?: () => void;
  /** Tooltip for that pencil. Defaults to "Edit workflow value". */
  editInheritedTitle?: string;
}

export const HarnessDropdown: React.FC<HarnessDropdownProps> = ({
  id,
  value,
  onChange,
  triggerAriaLabel,
  ariaRequired,
  onBlur,
  triggerTitle,
  schemaPath = "harness",
  showDefault = false,
  defaultLabel,
  showStatus = true,
  harnessStatus,
  hiddenValues = [],
  onHideOption,
  onUnhideOption,
  defaultHarnessId,
  dropdownMaxHeight = "60vh",
  inline = false,
  disabled: disabledProp = false,
  shortcutTarget,
  onRequestClose,
  onEditInherited,
  editInheritedTitle = EDIT_WORKFLOW_VALUE_TITLE,
}) => {
  const disabled = useFieldDisabled(disabledProp);
  const [isOpen, setIsOpen] = useState(false);
  const reactId = useId();
  const listboxId = id
    ? `${id}-listbox`
    : `harness-listbox-${reactId.replace(/:/g, "")}`;
  const [showHidden, setShowHidden] = useState(false);
  const { retrying, retry } = useHarnessDetectionRetry(
    value === INHERIT_DEFAULT_OPTION || value === BULK_MIXED_OPTION
      ? undefined
      : (value as HarnessId)
  );
  // Re-detects every harness, so a CLI installed after startup shows up
  // without restarting. Unfocused, its toast lists everything now detected.
  const listRefresh = useHarnessDetectionRetry();
  const [narrowRef, isNarrow] = useElementNarrow<HTMLDivElement>(180);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const percentDirection = useUsagePercentDirection();

  const popupPos = useDropdownPortalPosition(
    buttonRef,
    isOpen,
    dropdownMaxHeight
  );
  const triggerUsageSnapshot = useHarnessUsageStore((s) =>
    value !== INHERIT_DEFAULT_OPTION
      ? s.snapshotsByHarness[value as HarnessId]
      : undefined
  );
  const triggerUsageDisplay = getHarnessUsageDisplay(
    triggerUsageSnapshot,
    percentDirection
  );

  const handleRetry = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    retry();
  };

  const closeDropdown = () => {
    setIsOpen(false);
    setShowHidden(false);
  };

  useClickOutside([buttonRef, popupRef], isOpen, closeDropdown, !inline);

  const handleSelect = (harnessId: string) => {
    onChange(harnessId);
    closeDropdown();
  };

  // ── Hide helpers ──────────────────────────────────────────────────────────
  const isHiddenValue = (h: HarnessId) => hiddenValues.includes(h);

  const defaultOptionLabel = defaultHarnessId
    ? `Inherit (${HARNESS_DISPLAY_NAMES[defaultHarnessId] ?? defaultHarnessId})`
    : (defaultLabel ?? "Default");

  // Rows in display order, as the keyboard sees them: hidden and
  // unavailable harnesses are skipped.
  const navigation = usePickerListbox({
    shortcutTarget,
    inline,
    isOpen: inline || isOpen,
    onOpen: () => setIsOpen(true),
    disabled,
    options: [
      ...(value === BULK_MIXED_OPTION
        ? [{ value: BULK_MIXED_OPTION, label: "(mixed)" }]
        : []),
      ...(showDefault
        ? [{ value: INHERIT_DEFAULT_OPTION, label: defaultOptionLabel }]
        : []),
      ...HARNESS_DISPLAY_ORDER.filter(
        (harness) =>
          !isHiddenValue(harness) &&
          isHarnessSelectable(harnessStatus?.[harness])
      ).map((harness) => ({
        value: harness,
        label: HARNESS_DISPLAY_NAMES[harness] ?? harness,
      })),
    ],
    selectedValue: value,
    onCommit: handleSelect,
    onDismiss: inline ? () => onRequestClose?.() : closeDropdown,
  });
  const isActiveRow = (rowValue: string) => navigation.activeValue === rowValue;

  const canHide = (h: HarnessId) =>
    !NON_HIDEABLE.includes(h) &&
    h !== (value as HarnessId) && // never hide the selected item
    !isHiddenValue(h);

  const totalHidden = HARNESS_DISPLAY_ORDER.filter(isHiddenValue).length;

  // ── Group renderer ────────────────────────────────────────────────────────
  const renderGroup = (harnesses: readonly HarnessId[]) =>
    harnesses.map((harness) => {
      const hidden = isHiddenValue(harness);
      if (hidden && !showHidden) return null;
      return (
        <HarnessRow
          key={harness}
          harness={harness}
          schemaPath={schemaPath}
          isSelected={value === harness}
          isActive={navigation.activeValue === harness}
          isHidden={hidden}
          showStatus={showStatus}
          narrow={isNarrow}
          percentDirection={percentDirection}
          harnessStatus={harnessStatus}
          canHideRow={canHide(harness)}
          onSelect={handleSelect}
          onHide={onHideOption}
          onUnhide={onUnhideOption ? () => onUnhideOption(harness) : undefined}
        />
      );
    });

  // ── Shared parts ─────────────────────────────────────────────────────────
  const defaultSentinelContent = defaultHarnessId ? (
    <span className="truncate flex items-center">
      {"Inherit ("}
      <HarnessIcon
        harnessId={defaultHarnessId}
        size={13}
        className="ml-0.5 mr-1"
      />
      {HARNESS_DISPLAY_NAMES[defaultHarnessId] ?? defaultHarnessId}
      {")"}
    </span>
  ) : (
    (defaultLabel ?? "Default")
  );

  const scrollableList = (
    <div
      ref={navigation.listRef}
      id={listboxId}
      role="listbox"
      tabIndex={-1}
      onKeyDown={navigation.onKeyDown}
      className="overflow-y-auto min-h-0 flex-1 outline-hidden"
    >
      {value === BULK_MIXED_OPTION && (
        <div
          {...{ [LISTBOX_OPTION_VALUE_ATTRIBUTE]: BULK_MIXED_OPTION }}
          className={`flex items-center ${dropdownOptionRowClass({
            selected: true,
            active: isActiveRow(BULK_MIXED_OPTION),
          })}`}
        >
          <button
            type="button"
            onClick={() => handleSelect(BULK_MIXED_OPTION)}
            aria-label="(mixed), harness"
            className={`flex-1 ${DROPDOWN_OPTION_CONTENT_CLASS} border-none bg-transparent cursor-inherit`}
          >
            (mixed)
          </button>
        </div>
      )}
      {/* "Default" sentinel (PromptPropertiesDrawer / FooterQuickPicker) */}
      {showDefault && (
        <div
          {...{ [LISTBOX_OPTION_VALUE_ATTRIBUTE]: INHERIT_DEFAULT_OPTION }}
          className={`flex items-center ${dropdownOptionRowClass({
            selected: value === INHERIT_DEFAULT_OPTION,
            active: isActiveRow(INHERIT_DEFAULT_OPTION),
          })}`}
        >
          <button
            type="button"
            onClick={() => handleSelect(INHERIT_DEFAULT_OPTION)}
            aria-label={schemaAriaLabel(defaultLabel ?? "Inherit", schemaPath, {
              omit: true,
            })}
            title={schemaOptionTitle(
              defaultLabel ?? "Inherit",
              undefined,
              schemaPath,
              { omit: true }
            )}
            className={`flex-1 min-w-0 ${DROPDOWN_OPTION_CONTENT_CLASS} focus:outline-hidden border-none bg-transparent cursor-inherit flex items-center`}
          >
            {defaultSentinelContent}
          </button>
          {onEditInherited && (
            <InheritEditButton
              title={editInheritedTitle}
              onClick={() => {
                closeDropdown();
                if (inline) onRequestClose?.();
                onEditInherited();
              }}
            />
          )}
        </div>
      )}

      {renderGroup(HARNESS_DISPLAY_ORDER)}
    </div>
  );

  const toggleBar = () => (
    <DropdownHiddenToggle
      hiddenCount={totalHidden}
      showHidden={showHidden}
      onToggle={() => setShowHidden((s) => !s)}
      trailingAction={
        <button
          type="button"
          onClick={listRefresh.retry}
          disabled={listRefresh.retrying}
          aria-label={
            listRefresh.retrying
              ? "Checking for installed harnesses"
              : "Refresh harness list"
          }
          title="Check again for installed harnesses"
          className="shrink-0 flex items-center gap-1 px-2 py-1.5 text-xs text-description-fg border-l border-dropdown-border hover:enabled:bg-list-hover-bg hover:enabled:text-foreground disabled:cursor-wait focus:outline-hidden border-y-0 border-r-0 bg-transparent transition-colors"
        >
          <Icon
            name={listRefresh.retrying ? "loading" : "refresh"}
            className={listRefresh.retrying ? "codicon-modifier-spin" : ""}
          />
          {!isNarrow && (listRefresh.retrying ? "Checking…" : "Refresh")}
        </button>
      }
    />
  );

  // ── Inline mode (FooterQuickPicker) ───────────────────────────────────────
  if (inline) {
    return (
      <div ref={narrowRef} className="flex flex-col flex-1 min-h-0">
        {scrollableList}
        {toggleBar()}
      </div>
    );
  }

  // ── Trigger + dropdown mode ───────────────────────────────────────────────
  const triggerLabel =
    value === BULK_MIXED_OPTION
      ? "(mixed)"
      : value === INHERIT_DEFAULT_OPTION
        ? (defaultLabel ?? "Default")
        : (HARNESS_DISPLAY_NAMES[value as HarnessId] ?? value);

  const triggerStatus =
    showStatus && value !== INHERIT_DEFAULT_OPTION && harnessStatus
      ? harnessStatus[value as HarnessId]
      : undefined;
  const triggerSchemaValue =
    value === INHERIT_DEFAULT_OPTION || value === BULK_MIXED_OPTION
      ? { omit: true as const }
      : value;
  const triggerStatusHint =
    triggerStatus &&
    (isHarnessVersionBelowMinimum(triggerStatus) ||
      (!triggerStatus.available &&
        triggerStatus.status !== HARNESS_STATUS_STRINGS.CHECKING))
      ? getHarnessAvailabilityPhrase(triggerStatus)
      : undefined;

  return (
    <div className="relative inline-block w-full" ref={narrowRef}>
      {/* Trigger button */}
      <div className="flex items-center gap-1">
        <button
          ref={buttonRef}
          id={id}
          type="button"
          disabled={disabled}
          aria-disabled={disabled}
          onClick={() =>
            setIsOpen((prev) => {
              if (prev) setShowHidden(false);
              return !prev;
            })
          }
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          aria-controls={listboxId}
          onBlur={onBlur}
          aria-label={schemaAriaLabel(
            `${triggerAriaLabel ?? triggerLabel}${ariaRequired ? " (required)" : ""}`,
            schemaPath,
            triggerSchemaValue
          )}
          title={
            disabled && triggerTitle
              ? triggerTitle
              : withPickerShortcutHint(
                  schemaTitle(
                    schemaPath,
                    triggerSchemaValue,
                    triggerTitle ?? triggerStatusHint
                  ),
                  shortcutTarget
                )
          }
          className="cy-select-trigger cy-dropdown-row flex-1 min-w-0"
        >
          <span className="flex items-center gap-1.5 min-w-0">
            {value === BULK_MIXED_OPTION ? (
              <span className="truncate">(mixed)</span>
            ) : value === INHERIT_DEFAULT_OPTION ? (
              defaultSentinelContent
            ) : (
              <>
                <HarnessIcon harnessId={value as HarnessId} size={13} />
                <span className="truncate">{triggerLabel}</span>
              </>
            )}
          </span>
          <div className="flex items-center gap-1">
            {!isNarrow && triggerUsageDisplay.percentOnly && (
              <span className="text-xxs text-description-fg">
                {triggerUsageDisplay.percentOnly}
              </span>
            )}
            {triggerStatus && <StatusIndicator status={triggerStatus} />}
            <Icon name={`chevron-${isOpen ? "up" : "down"}`} />
          </div>
        </button>
        {triggerStatus?.status === HARNESS_STATUS_STRINGS.UNAVAILABLE && (
          <button
            type="button"
            onClick={handleRetry}
            disabled={retrying}
            aria-label={
              retrying
                ? "Retrying harness detection"
                : "Retry harness detection"
            }
            title="Retry harness detection"
            className="shrink-0 px-1.5 py-1 text-xxs text-description-fg hover:text-foreground focus:outline-hidden border-none bg-transparent disabled:cursor-wait"
          >
            {retrying ? (
              <Icon name="loading" className="animate-spin" />
            ) : (
              "Retry"
            )}
          </button>
        )}
      </div>

      <DropdownPortal isOpen={isOpen} popupPos={popupPos} ref={popupRef}>
        {scrollableList}
        {toggleBar()}
      </DropdownPortal>
    </div>
  );
};
