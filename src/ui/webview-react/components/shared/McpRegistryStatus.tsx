import React from "react";
import { useMcpManagerStore } from "@store/mcpManagerStore";
import { Icon } from "./Icon";

const REFRESH_LABEL = "Refresh MCP servers";

/** Re-reads the registry files, which can be edited outside ctrlyoke. */
export const McpRegistryRefreshButton: React.FC = () => {
  const isLoading = useMcpManagerStore((state) => state.isLoadingRegistry);
  const requestServers = useMcpManagerStore((state) => state.requestServers);
  return (
    <button
      type="button"
      onClick={requestServers}
      disabled={isLoading}
      className="ml-auto flex shrink-0 items-center text-description-fg transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
      title={REFRESH_LABEL}
      aria-label={REFRESH_LABEL}
    >
      <Icon
        name="refresh"
        className={isLoading ? "codicon-modifier-spin" : ""}
      />
    </button>
  );
};

/** Names each registry file that couldn't be read, and how to recover. */
export const McpRegistryErrors: React.FC = () => {
  const errors = useMcpManagerStore((state) => state.registryErrors);
  if (errors.length === 0) return null;
  return (
    <div
      className="flex items-start gap-1 px-1 text-xs text-error-fg"
      role="alert"
      data-settings-search-ignore
    >
      <Icon name="error" className="mt-px shrink-0" />
      <div className="min-w-0 space-y-1 wrap-anywhere">
        {errors.map((error) => (
          <p key={error}>{error}</p>
        ))}
        <p>Fix the problem, then click the refresh button above.</p>
      </div>
    </div>
  );
};
