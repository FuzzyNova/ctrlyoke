import React from "react";
import { HarnessIcon } from "./HarnessIcon";
import type { HarnessId } from "../../types/messages";
import type { TabIconOverride } from "./tabBadgeUtils";
import { Icon } from "./Icon";

/**
 * Where a tab's icon comes from. Every tab names exactly one, so no kind is
 * the implicit fallback for a tab that names none.
 */
export type SegmentedTabIcon =
  | { codicon: string; customIcon?: never; harnessIcon?: never }
  /** A class from the custom-icon pipeline, drawn as `custom-icon icon-<name>`. */
  | { customIcon: string; codicon?: never; harnessIcon?: never }
  /** The active harness's logo (a robot codicon until `harnessId` is known). */
  | { harnessIcon: true; codicon?: never; customIcon?: never };

export type SegmentedTab<Id extends string> = {
  id: Id;
  label: string;
  /** Tab is visible but shows "Coming Soon" placeholder content. */
  placeholder?: boolean;
} & SegmentedTabIcon;

export interface SegmentedTabBarProps<Id extends string> {
  tabs: readonly SegmentedTab<Id>[];
  activeTab: Id;
  onTabChange: (id: Id) => void;
  /** Accessible name for this tablist. */
  ariaLabel: string;
  /** Active harness ID for tabs with `harnessIcon`. */
  harnessId?: HarnessId;
  /** Per-tab icon/color overrides driven by resolved property state. */
  tabOverrides?: Partial<Record<Id, TabIconOverride>>;
  /** Per-tab settings search match counts; undefined means search is inactive. */
  matchCount?: Partial<Record<Id, number>>;
  /** Override the wrapper div className. */
  className?: string;
}

export function SegmentedTabBar<Id extends string>({
  tabs,
  activeTab,
  onTabChange,
  ariaLabel,
  harnessId,
  tabOverrides,
  matchCount,
  className,
}: SegmentedTabBarProps<Id>): React.ReactElement {
  return (
    <div
      className={`${
        className ??
        "flex items-center border-t border-panel-border bg-sidebar-bg overflow-x-hidden h-10"
      } cy-no-select`}
      role="tablist"
      aria-label={ariaLabel}
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        const override = tabOverrides?.[tab.id];
        const count = matchCount?.[tab.id];
        const accessibleLabel =
          count === undefined ? tab.label : `${tab.label}, ${count} matches`;
        const codicon = override?.codicon ?? tab.codicon;
        const customIcon = codicon ? undefined : tab.customIcon;
        const statusColor = override?.statusColor;
        const inactiveColor =
          statusColor ?? override?.color ?? "text-description-fg";
        const activeColor =
          statusColor ?? override?.activeColor ?? "text-foreground";
        const hoverColor = statusColor
          ? ""
          : (override?.hoverColor ?? "hover:text-foreground");
        const hoverClass = !isActive
          ? `${hoverColor} hover:border-b-panel-border`
          : "";
        // A status color stays on in every state; like the Harness tab's
        // icon, it is only dimmed while the tab is neither selected nor hovered.
        const iconOpacity =
          statusColor && !isActive
            ? "opacity-80 group-hover:opacity-100 transition-opacity"
            : "";

        return (
          <button
            key={tab.id}
            type="button"
            title={accessibleLabel}
            aria-label={accessibleLabel}
            role="tab"
            aria-selected={isActive}
            className={`cy-tab-hc${isActive ? " cy-tab-hc-selected" : ""} group relative flex-1 flex items-center justify-center py-2 transition-colors cursor-pointer border-b-2 ${
              isActive
                ? `border-b-focus-border ${activeColor}`
                : `border-b-transparent ${inactiveColor} ${hoverClass}${tab.placeholder ? " opacity-60" : ""}`
            }${count === 0 ? " opacity-40" : ""}`}
            onClick={() => onTabChange(tab.id)}
          >
            {codicon ? (
              <span className="relative inline-flex">
                <Icon
                  name={codicon}
                  className={iconOpacity}
                  style={{ fontSize: 20 }}
                />
                {override?.badgeCodicon ? (
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-1 -right-1 flex h-[13px] w-[13px] items-center justify-center rounded-full bg-sidebar-bg"
                  >
                    <Icon
                      name={override.badgeCodicon}
                      className={override.badgeColor ?? ""}
                      style={{ fontSize: 11 }}
                    />
                  </span>
                ) : null}
              </span>
            ) : customIcon ? (
              <i
                aria-hidden="true"
                className={`custom-icon icon-large icon-${customIcon} ${iconOpacity}`}
              />
            ) : tab.harnessIcon && harnessId ? (
              <HarnessIcon
                harnessId={harnessId}
                size={20}
                className={
                  isActive ? "opacity-100" : "opacity-80 hover:opacity-100"
                }
              />
            ) : (
              <Icon name="robot" style={{ fontSize: 20 }} />
            )}
            {count !== undefined && (
              <span
                aria-hidden="true"
                className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-badge-bg px-1 text-[9px] leading-none text-badge-fg"
              >
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
