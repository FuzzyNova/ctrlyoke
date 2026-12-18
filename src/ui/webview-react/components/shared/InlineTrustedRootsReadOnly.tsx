import React from "react";
import {
  FILE_WORKFLOW_TEXT,
  INLINE_PROJECTION_UI_TEXT,
} from "@root/types/DashboardConstants";

/**
 * An inline workflow's Trusted External Roots: always the top-level workflow's
 * own set (I2), so it is listed, never edited. `null` is the parent's explicit
 * "no external roots".
 */
export const InlineTrustedRootsReadOnly: React.FC<{
  roots: readonly string[] | null;
  fileChild?: boolean;
  reason?: string;
}> = ({ roots, fileChild, reason }) => (
  <div data-testid="inline-trusted-roots" className="flex flex-col gap-1">
    {roots === null || roots.length === 0 ? (
      <p className="m-0 text-xs text-foreground">None</p>
    ) : (
      <ul className="m-0 list-none p-0 text-xs text-foreground">
        {roots.map((root) => (
          <li key={root} className="truncate" title={root}>
            {root}
          </li>
        ))}
      </ul>
    )}
    <p className="m-0 text-xxs text-description-fg">
      {reason ??
        (fileChild
          ? FILE_WORKFLOW_TEXT.TRUSTED_ROOTS
          : INLINE_PROJECTION_UI_TEXT.TRUSTED_ROOTS_PARENT_NOTE)}
    </p>
  </div>
);
