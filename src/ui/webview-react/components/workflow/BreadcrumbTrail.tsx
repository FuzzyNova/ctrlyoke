import React from "react";
import { Icon } from "../shared/Icon";

/** A crumb's chevron menu: other attempts (or passes) of the same step. */
export interface BreadcrumbCrumbMenu {
  /** Accessible name of the chevron button and the list. */
  label: string;
  items: Array<{
    key: string | number;
    label: string;
    current?: boolean;
    onSelect: () => void;
  }>;
}

/** One level of a breadcrumb after the root. The last crumb is the page on screen. */
export interface BreadcrumbCrumb {
  key: string | number;
  label: string;
  title?: string;
  /** Absent for a level that cannot be jumped to (an ellipsis) and for the current page. */
  onSelect?: () => void;
  /** Present when the level has more than one choice (attempts, passes). */
  menu?: BreadcrumbCrumbMenu;
}

/** The chevron beside a crumb and the list it opens. */
const CrumbMenu: React.FC<{ menu: BreadcrumbCrumbMenu }> = ({ menu }) => {
  const [open, setOpen] = React.useState(false);
  return (
    <span className="relative flex shrink-0">
      <button
        type="button"
        className="flex items-center border-0 bg-transparent p-0 text-description-fg hover:text-foreground cursor-pointer"
        onClick={() => setOpen(!open)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={menu.label}
        title={menu.label}
      >
        <Icon name="chevron-down" />
      </button>
      {open && (
        <ul
          aria-label={menu.label}
          className="absolute left-0 top-full z-50 mt-1 min-w-32 list-none rounded-sm border border-panel-border bg-editor-bg p-1 shadow-lg"
        >
          {menu.items.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                aria-current={item.current ? "true" : undefined}
                className="flex w-full items-center gap-2 rounded-sm border-0 bg-transparent px-2 py-1 text-left text-sm text-foreground hover:bg-list-hover-bg"
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                <span className={item.current ? "font-semibold" : undefined}>
                  {item.label}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
};

interface BreadcrumbTrailProps {
  className?: string;
  /** Accessible name of the `<nav>`. */
  navLabel: string;
  rootLabel: string;
  rootTitle: string;
  /** Absent when the root cannot be opened (it is gone): it then renders as plain text. */
  onSelectRoot?: () => void;
  crumbs: BreadcrumbCrumb[];
  /** Where Back goes, named in its label. */
  backLabel: string;
  /** Absent when there is nowhere to go back to: Back is then not shown. */
  onBack?: () => void;
}

/**
 * The header's breadcrumb markup: Back on the left, then `Root › crumb › …`
 * with the last crumb as the current page. Shared by the inline-workflow
 * frames, an opened Test run and a sub-workflow's child run, which differ only
 * in what a click asks for.
 */
export const BreadcrumbTrail: React.FC<BreadcrumbTrailProps> = ({
  className = "",
  navLabel,
  rootLabel,
  rootTitle,
  onSelectRoot,
  crumbs,
  backLabel,
  onBack,
}) => (
  <div className={`flex items-center min-w-0 gap-1 ${className}`}>
    {onBack && (
      <button
        type="button"
        onClick={onBack}
        title={`Back to ${backLabel}`}
        aria-label={`Back to ${backLabel}`}
        className="control-button flex shrink-0 items-center justify-center h-full px-1 border-0 bg-transparent text-btn-secondary-fg hover:bg-btn-secondary-hover"
      >
        <Icon name="arrow-left" className="w-4 h-4" />
      </button>
    )}
    <nav aria-label={navLabel} className="min-w-0">
      <ol className="flex items-center min-w-0 gap-1 list-none m-0 p-0 text-sm">
        <li className="flex items-center min-w-0 shrink-0">
          {onSelectRoot ? (
            <button
              type="button"
              onClick={onSelectRoot}
              title={rootTitle}
              className="truncate bg-transparent border-0 p-0 text-link-fg hover:underline cursor-pointer"
            >
              {rootLabel}
            </button>
          ) : (
            <span title={rootTitle} className="truncate opacity-60">
              {rootLabel}
            </span>
          )}
        </li>
        {crumbs.map((crumb, index) => {
          const isCurrent = index === crumbs.length - 1;
          return (
            <li key={crumb.key} className="flex items-center min-w-0 gap-1">
              <span aria-hidden="true" className="opacity-60">
                ›
              </span>
              {isCurrent ? (
                <span
                  aria-current="page"
                  title={crumb.title}
                  className="truncate font-semibold"
                >
                  {crumb.label}
                </span>
              ) : crumb.onSelect ? (
                <button
                  type="button"
                  onClick={crumb.onSelect}
                  title={crumb.title}
                  className="truncate bg-transparent border-0 p-0 text-link-fg hover:underline cursor-pointer"
                >
                  {crumb.label}
                </button>
              ) : (
                <span title={crumb.title} className="truncate opacity-60">
                  {crumb.label}
                </span>
              )}
              {crumb.menu && <CrumbMenu menu={crumb.menu} />}
            </li>
          );
        })}
      </ol>
    </nav>
  </div>
);
