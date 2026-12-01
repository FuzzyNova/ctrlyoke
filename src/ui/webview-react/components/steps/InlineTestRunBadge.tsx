import React from "react";
import {
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
} from "@root/types/DashboardConstants";
import { Icon } from "../shared/Icon";

export function InlineTestRunBadge({
  crumbLabel,
  onOpen,
  className = "",
}: {
  crumbLabel: string;
  onOpen: () => void;
  className?: string;
}): React.ReactElement {
  return (
    <button
      type="button"
      className={`${className} inline-flex items-center gap-1 text-xxs text-link-fg hover:underline`}
      title={`${INLINE_PROJECTION_UI_TEXT.TEST_RUN_BADGE_TITLE} (${crumbLabel})`}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      <Icon name={INLINE_TEST_RUN_ICON} />
      {INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL}
    </button>
  );
}
