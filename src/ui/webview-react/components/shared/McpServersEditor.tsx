import {
  INHERIT_DEFAULT_OPTION,
  MCP_SERVER_IDS,
} from "@root/types/DashboardConstants";
import { COLUMN_HEADING_CLASS } from "./headingStyles";
import {
  MCP_APPEND_STEP_TOOL_NAME,
  MCP_CLAIM_PATHS_TOOL_NAME,
  MCP_LIST_HARNESSES_TOOL_NAME,
  MCP_EDIT_STEP_TOOL_NAME,
  MCP_GLOBAL_STATUS_TOOL_NAME,
  MCP_POST_NOTE_TOOL_NAME,
  MCP_READ_NOTES_TOOL_NAME,
  MCP_READ_OUTPUT_TOOL_NAME,
  MCP_RELEASE_PATHS_TOOL_NAME,
  MCP_REMOVE_STEP_TOOL_NAME,
  MCP_REORDER_STEPS_TOOL_NAME,
  MCP_WORKFLOW_STATUS_TOOL_NAME,
} from "@root/utils/McpToolDefinitions";
import React, { useEffect, useMemo, useState } from "react";
import type { McpServerConfig } from "@root/types/CtrlYokeTypes";
import type { ManagedMcpServer } from "@root/types/WebviewMessageTypes";
import type { CompatibilityDiagnostic } from "@root/types/CompatibilityTypes";
import { useMcpManagerStore } from "../../store/mcpManagerStore";
import { useUiStore } from "@store/uiStore";
import { findLiteralCredentialEnvKeys } from "./KeyValueMapHelpers";
import { FieldDiagnostic } from "./FieldDiagnostic";
import { toFieldDiagnostic } from "@utils/compatibilityDiagnostics";
import { Icon } from "./Icon";
import {
  McpRegistryErrors,
  McpRegistryRefreshButton,
} from "./McpRegistryStatus";
import { FullWidthButton } from "./Button";
import { SettingSourceBadge } from "./SettingSourceBadge";
import {
  getMcpServerDetailRows,
  getMcpServerSummary,
} from "@utils/mcpServerDisplay";

type McpServerEntry = string | McpServerConfig;

export type McpServersValue = McpServerEntry[] | null | undefined;

interface ListedServer {
  id: string;
  config: McpServerConfig;
  enabled: boolean;
  managed?: ManagedMcpServer;
  /** Selected but known not to be installed; false while that is unknown. */
  isLegacy: boolean;
}

/**
 * The two capability families the built-in ctrlyoke server delivers, tracking
 * `MCP_WORKFLOW_TOOL_NAMES` and `MCP_COORDINATION_TOOL_NAMES`. Workflow tools
 * read and mutate this workflow; coordination tools talk to the other agents
 * sharing this execution root.
 */
export const CTRLYOKE_TOOL_GROUPS = {
  WORKFLOW: "workflow",
  COORDINATION: "coordination",
} as const;

export type CtrlYokeToolGroup =
  (typeof CTRLYOKE_TOOL_GROUPS)[keyof typeof CTRLYOKE_TOOL_GROUPS];

/** Rendered order and heading for each group's checkbox block. */
const CTRLYOKE_TOOL_GROUP_LABELS: [CtrlYokeToolGroup, string][] = [
  [CTRLYOKE_TOOL_GROUPS.WORKFLOW, "Workflow"],
  [CTRLYOKE_TOOL_GROUPS.COORDINATION, "Coordination"],
];

/**
 * User-visible ctrlyoke MCP tools that can be selectively disabled. Must stay
 * exhaustive over `MCP_WORKFLOW_TOOL_NAMES` and `MCP_COORDINATION_TOOL_NAMES` —
 * a tool missing here has no off switch in the UI, and the "N of M tools
 * enabled" count silently under-reports. `McpServersEditor.test.tsx` asserts
 * the coverage. `submit_commit_message` is deliberately absent: it is attached
 * only to ctrlyoke's own commit-message runs, never to an authored step.
 */
export const CTRLYOKE_USER_TOOLS: {
  id: string;
  label: string;
  description: string;
  group: CtrlYokeToolGroup;
}[] = [
  {
    id: MCP_WORKFLOW_STATUS_TOOL_NAME,
    label: "Workflow status",
    description: "Read this workflow's steps and execution state",
    group: CTRLYOKE_TOOL_GROUPS.WORKFLOW,
  },
  {
    id: MCP_APPEND_STEP_TOOL_NAME,
    label: "Append step",
    description: "Add prompts after the current step or at the end",
    group: CTRLYOKE_TOOL_GROUPS.WORKFLOW,
  },
  {
    id: MCP_LIST_HARNESSES_TOOL_NAME,
    label: "List harnesses",
    description: "List installed harnesses and their available models",
    group: CTRLYOKE_TOOL_GROUPS.WORKFLOW,
  },
  {
    id: MCP_READ_OUTPUT_TOOL_NAME,
    label: "Read output",
    description: "Read AI response text from completed steps",
    group: CTRLYOKE_TOOL_GROUPS.WORKFLOW,
  },
  {
    id: MCP_GLOBAL_STATUS_TOOL_NAME,
    label: "Global status",
    description: "List all workflows running in this workspace",
    group: CTRLYOKE_TOOL_GROUPS.WORKFLOW,
  },
  {
    id: MCP_EDIT_STEP_TOOL_NAME,
    label: "Edit step",
    description: "Change a not-yet-executed step's prompt or configuration",
    group: CTRLYOKE_TOOL_GROUPS.WORKFLOW,
  },
  {
    id: MCP_REMOVE_STEP_TOOL_NAME,
    label: "Remove step",
    description: "Delete a not-yet-executed step",
    group: CTRLYOKE_TOOL_GROUPS.WORKFLOW,
  },
  {
    id: MCP_REORDER_STEPS_TOOL_NAME,
    label: "Reorder steps",
    description: "Change the order of the not-yet-executed steps",
    group: CTRLYOKE_TOOL_GROUPS.WORKFLOW,
  },
  {
    id: MCP_POST_NOTE_TOOL_NAME,
    label: "Post note",
    description:
      "Post a note to the shared board for agents in this execution root",
    group: CTRLYOKE_TOOL_GROUPS.COORDINATION,
  },
  {
    id: MCP_READ_NOTES_TOOL_NAME,
    label: "Read notes",
    description: "Read notes other agents posted to the shared board",
    group: CTRLYOKE_TOOL_GROUPS.COORDINATION,
  },
  {
    id: MCP_CLAIM_PATHS_TOOL_NAME,
    label: "Claim paths",
    description: "Advisory claim on files this agent is about to edit",
    group: CTRLYOKE_TOOL_GROUPS.COORDINATION,
  },
  {
    id: MCP_RELEASE_PATHS_TOOL_NAME,
    label: "Release paths",
    description: "Release this agent's advisory file claims",
    group: CTRLYOKE_TOOL_GROUPS.COORDINATION,
  },
];

function isMatchingServerEntry(entry: McpServerEntry, id: string): boolean {
  return typeof entry === "string" ? entry === id : entry.id === id;
}

function hasCtrlYoke(arr: McpServerEntry[]): boolean {
  return arr.some((entry) =>
    isMatchingServerEntry(entry, MCP_SERVER_IDS.CTRLYOKE)
  );
}

/** Return the ctrlyoke entry as an McpServerConfig object, or undefined if not present. */
function getCtrlYokeConfig(arr: McpServerEntry[]): McpServerConfig | undefined {
  return arr.find(
    (entry): entry is McpServerConfig =>
      typeof entry === "object" &&
      entry !== null &&
      entry.id === MCP_SERVER_IDS.CTRLYOKE
  );
}

function getNonCtrlYokeEntries(arr: McpServerEntry[]): McpServerEntry[] {
  return arr.filter(
    (entry) => !isMatchingServerEntry(entry, MCP_SERVER_IDS.CTRLYOKE)
  );
}

function buildArray(
  includeCtrlYoke: boolean,
  ctrlyokeDeniedTools: string[],
  serverEntries: McpServerEntry[]
): McpServerEntry[] {
  const result: McpServerEntry[] = [];
  if (includeCtrlYoke) {
    result.push(
      ctrlyokeDeniedTools.length > 0
        ? { id: "ctrlyoke", deniedTools: ctrlyokeDeniedTools }
        : "ctrlyoke"
    );
  }
  result.push(...getNonCtrlYokeEntries(serverEntries));
  return result;
}

function buildListedServers(
  value: McpServersValue,
  managedServers: ManagedMcpServer[] | undefined,
  hasRegistryErrors: boolean
): ListedServer[] {
  const entries = Array.isArray(value) ? value : [];
  const enabledIds = new Set<string>();
  const configuredServers = new Map<string, McpServerConfig>();

  for (const entry of getNonCtrlYokeEntries(entries)) {
    if (typeof entry === "string") {
      enabledIds.add(entry);
      continue;
    }

    enabledIds.add(entry.id);
    configuredServers.set(entry.id, entry);
  }

  const managedList = managedServers ?? [];
  const managedIds = new Set(managedList.map((server) => server.id));

  const installedRows = managedList.map<ListedServer>((server) => ({
    id: server.id,
    config: configuredServers.get(server.id) ?? server.config,
    enabled: enabledIds.has(server.id),
    managed: server,
    isLegacy: false,
  }));

  const legacyRows = [...enabledIds]
    .filter((id) => !managedIds.has(id))
    .map<ListedServer>((id) => ({
      id,
      config: configuredServers.get(id) ?? { id },
      enabled: true,
      isLegacy: managedServers !== undefined && !hasRegistryErrors,
    }));

  return [...installedRows, ...legacyRows];
}

function TruncatedServerText({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  return (
    <span className={`min-w-0 truncate ${className}`.trim()} title={value}>
      {value}
    </span>
  );
}

/**
 * The user/workspace scopes a managed server is installed in, drawn with the
 * settings drawer's standard source badge. Renders nothing for a legacy row.
 */
function ServerScopeBadges({
  server,
  className = "",
}: {
  server: ListedServer;
  className?: string;
}) {
  const uniqueScopes = [
    ...new Set(
      server.managed?.locations.map((location) => location.scope) ?? []
    ),
  ];
  if (uniqueScopes.length === 0) return null;
  return (
    <div className={`flex flex-wrap gap-1 ${className}`.trim()}>
      {uniqueScopes.map((scope) => (
        <SettingSourceBadge
          key={scope}
          source={scope}
          title={`Installed in ${scope} MCP config`}
        />
      ))}
    </div>
  );
}

function ServerDetails({ server }: { server: ListedServer }) {
  const detailRows = getMcpServerDetailRows(server.config);

  return (
    <div className="space-y-2 border-t border-panel-border px-3 pb-3 pt-2">
      <div className="grid min-w-0 gap-1 sm:grid-cols-2">
        {detailRows
          .filter((row) => row.value)
          .map((row) => (
            <div
              key={row.label}
              className="flex min-w-0 items-baseline gap-1 text-xs text-description-fg"
            >
              <span className="shrink-0 font-mono text-foreground">
                {row.label}:
              </span>
              <TruncatedServerText value={row.value!} className="flex-1" />
            </div>
          ))}
      </div>

      {server.managed ? (
        <div className="space-y-1">
          <div className={COLUMN_HEADING_CLASS}>Installed In</div>
          <ServerScopeBadges server={server} />
        </div>
      ) : server.isLegacy ? (
        <div className="text-xs text-description-fg">
          This server is currently configured but is not installed in MCP
          Manager.
        </div>
      ) : null}
      {findLiteralCredentialEnvKeys(server.config.env).length > 0 && (
        <p
          className="flex items-start gap-1 text-xxs text-warning-fg"
          role="alert"
        >
          <Icon name="warning" className="mt-px" />
          <span>
            Environment values look like pasted credentials. Use $
            {"${secret:NAME}"} references in MCP Manager.
          </span>
        </p>
      )}
    </div>
  );
}

function McpServersPanel({
  value,
  rows,
  ctrlyokeEnabled,
  ctrlyokeDeniedTools,
  onToggleCtrlYoke,
  onToggleCtrlYokeTool,
  onToggleServer,
  expandedId,
  onExpandedIdChange,
  readOnly,
  fillHeight,
  isLoadingManagedServers,
  managedServers,
  onManageServers,
  builtInFootnote,
}: {
  value: McpServersValue;
  rows: ListedServer[];
  ctrlyokeEnabled: boolean;
  ctrlyokeDeniedTools: string[];
  onToggleCtrlYoke?: () => void;
  onToggleCtrlYokeTool?: (toolId: string) => void;
  onToggleServer?: (serverId: string) => void;
  expandedId: string | null;
  onExpandedIdChange: (id: string | null) => void;
  readOnly: boolean;
  fillHeight: boolean;
  isLoadingManagedServers: boolean;
  managedServers: ManagedMcpServer[] | undefined;
  onManageServers?: () => void;
  builtInFootnote?: React.ReactNode;
}) {
  const arr = Array.isArray(value) ? value : [];
  const hasRegistryErrors = useMcpManagerStore(
    (state) => state.registryErrors.length > 0
  );
  const hasLegacyRows = rows.some((row) => row.isLegacy);
  const showEmptyHint =
    rows.length === 0 && (managedServers?.length ?? 0) === 0;

  return (
    <div
      className={`flex min-w-0 flex-col gap-2${fillHeight ? " flex-1 min-h-0" : ""}`}
    >
      <div className="flex flex-col gap-1">
        <div className={COLUMN_HEADING_CLASS}>Built-in</div>
        <div
          className={`flex flex-col rounded-sm border transition-colors ${
            ctrlyokeEnabled
              ? "border-focus-border bg-editor-bg"
              : "border-panel-border"
          }`}
        >
          <button
            type="button"
            onClick={readOnly ? undefined : onToggleCtrlYoke}
            aria-label={
              ctrlyokeEnabled
                ? "Disable ctrlyoke MCP server"
                : "Enable ctrlyoke MCP server"
            }
            disabled={readOnly}
            className={`flex items-start gap-2 px-2 py-1.5 text-left rounded-t transition-colors ${
              readOnly ? "cursor-default" : "hover:bg-toolbar-hover-bg"
            }`}
          >
            <input
              type="checkbox"
              checked={ctrlyokeEnabled}
              readOnly
              aria-label="ctrlyoke enabled"
              className="pointer-events-none"
              tabIndex={-1}
            />
            <span className="flex min-w-0 flex-col">
              <span className="text-xs font-medium text-foreground">
                ctrlyoke
              </span>
              <span className="text-xxs text-description-fg">
                {ctrlyokeEnabled && ctrlyokeDeniedTools.length > 0
                  ? `${CTRLYOKE_USER_TOOLS.length - ctrlyokeDeniedTools.length} of ${CTRLYOKE_USER_TOOLS.length} tools enabled`
                  : "Workflow control and agent coordination"}
              </span>
            </span>
          </button>

          {ctrlyokeEnabled && (
            <div className="flex flex-col gap-1 border-t border-panel-border px-2 pb-1.5 pt-1">
              {CTRLYOKE_TOOL_GROUP_LABELS.map(([group, groupLabel]) => (
                <div key={group} className="flex flex-col gap-0.5">
                  <div className={`px-1 ${COLUMN_HEADING_CLASS}`}>
                    {groupLabel}
                  </div>
                  {CTRLYOKE_USER_TOOLS.filter(
                    (tool) => tool.group === group
                  ).map((tool) => {
                    const denied = ctrlyokeDeniedTools.includes(tool.id);
                    return (
                      <button
                        key={tool.id}
                        type="button"
                        onClick={
                          readOnly
                            ? undefined
                            : () => onToggleCtrlYokeTool?.(tool.id)
                        }
                        disabled={readOnly}
                        title={tool.description}
                        className={`flex items-center gap-1.5 rounded-sm px-1 py-0.5 text-left transition-colors ${
                          readOnly
                            ? "cursor-default"
                            : "hover:bg-toolbar-hover-bg"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={!denied}
                          readOnly
                          className="pointer-events-none"
                          tabIndex={-1}
                        />
                        <span className="text-xxs font-medium text-foreground">
                          {tool.label}
                        </span>
                        <span className="ml-auto truncate font-mono text-xxs text-description-fg">
                          {tool.id}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
        {builtInFootnote}
      </div>

      <div
        className={`flex flex-col gap-1${fillHeight ? " flex-1 min-h-0" : ""}`}
      >
        <div className="flex items-center gap-2">
          <div className={COLUMN_HEADING_CLASS}>Installed Servers</div>
          <McpRegistryRefreshButton />
        </div>
        <McpRegistryErrors />

        {isLoadingManagedServers && managedServers === undefined && (
          <div className="flex items-center gap-1.5 px-1 text-xs text-description-fg">
            <Icon name="loading" className="codicon-modifier-spin" />
            Loading installed servers…
          </div>
        )}

        {!isLoadingManagedServers && !hasRegistryErrors && showEmptyHint && (
          <div className="px-1 text-xs text-description-fg italic">
            No servers installed. Add servers in Settings → MCP Manager.
          </div>
        )}

        {!showEmptyHint && (
          <div
            className={`flex flex-col gap-1${fillHeight ? " flex-1 min-h-0 overflow-y-auto pr-1" : ""}`}
          >
            {rows.map((server) => {
              const { enabled: isServerEnabled } = server;
              const isExpanded = expandedId === server.id;
              const displayName =
                server.managed?.displayName?.trim() || server.config.id;

              return (
                <div
                  key={server.id}
                  className={`rounded-sm border bg-editor-bg transition-colors ${
                    isServerEnabled
                      ? "border-focus-border"
                      : "border-panel-border"
                  }`}
                >
                  <div className="flex items-center gap-1 px-2 py-1.5">
                    <button
                      type="button"
                      onClick={
                        readOnly ? undefined : () => onToggleServer?.(server.id)
                      }
                      disabled={readOnly}
                      className="-my-1.5 -ml-2 -mr-1 flex shrink-0 items-center self-stretch py-1.5 pl-2 pr-1"
                      aria-label={
                        isServerEnabled
                          ? `Disable ${server.id}`
                          : `Enable ${server.id}`
                      }
                      title={
                        isServerEnabled
                          ? `Disable ${server.id}`
                          : `Enable ${server.id}`
                      }
                    >
                      <input
                        type="checkbox"
                        checked={isServerEnabled}
                        readOnly
                        className="pointer-events-none"
                        tabIndex={-1}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onExpandedIdChange(isExpanded ? null : server.id)
                      }
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <Icon
                        name={`chevron-${isExpanded ? "down" : "right"}`}
                        className="shrink-0 text-description-fg"
                      />
                      <TruncatedServerText
                        value={displayName}
                        className="flex-1 text-xs font-medium text-foreground"
                      />
                      {displayName !== server.config.id && (
                        <TruncatedServerText
                          value={server.config.id}
                          className="max-w-[40%] font-mono text-xxs text-description-fg"
                        />
                      )}
                    </button>
                  </div>

                  {!isExpanded && (
                    <div className="flex min-w-0 items-center gap-2 px-3 pb-2 text-xxs text-description-fg">
                      <TruncatedServerText
                        value={
                          server.isLegacy
                            ? "Not installed in MCP Manager"
                            : (getMcpServerSummary(server.config) ??
                              "Stored by ID")
                        }
                        className="flex-1"
                      />
                      <ServerScopeBadges
                        server={server}
                        className="shrink-0 justify-end"
                      />
                    </div>
                  )}

                  {isExpanded && <ServerDetails server={server} />}
                </div>
              );
            })}
          </div>
        )}

        {hasLegacyRows && (
          <div className="px-1 text-xxs text-description-fg">
            Legacy selections remain enabled until you remove them. Install them
            in MCP Manager to manage them here again.
          </div>
        )}

        {arr.length === 0 && !showEmptyHint && rows.length === 0 && (
          <div className="px-1 text-xs text-description-fg italic">
            None added
          </div>
        )}

        {onManageServers && (
          <FullWidthButton
            onClick={onManageServers}
            className="mb-1"
            title="Open MCP Manager in Settings to add, edit, or remove MCP servers"
          >
            <Icon name="settings-gear" />
            Manage MCP Servers
          </FullWidthButton>
        )}
      </div>
    </div>
  );
}

/**
 * McpServersEditor — Inline editor for the mcpServers property.
 *
 * When `showDefault` is true (prompt level, default):
 * - Two modes: Default (undefined) | Custom (array or empty)
 * - Default mode shows the inherited config in read-only form
 *
 * When `showDefault` is false (workflow/global level):
 * - No mode buttons — always shows the editable config
 * - null/undefined both treated as empty array for display
 */
export const McpServersEditor: React.FC<{
  controlId?: string;
  value: McpServersValue;
  onChange: (value: McpServersValue) => void;
  /** Text shown in the Default mode button (e.g. "Default (ctrlyoke)"). Only relevant when showDefault is true. */
  defaultLabel?: string;
  /**
   * When true (default): shows Default/Custom mode selector buttons.
   *   - Default mode: shows read-only config from inheritedValue
   *   - Custom mode: shows editable config
   * When false (workflow level): no mode buttons, always editable.
   */
  showDefault?: boolean;
  /**
   * The resolved/inherited value to display (read-only) when Default mode is active.
   * Only used when showDefault is true.
   */
  inheritedValue?: McpServersValue;
  /** When true, the installed server list expands to fill available vertical space. */
  fillHeight?: boolean;
  /** Persistent compatibility findings for authored server filters. */
  diagnostics?: readonly CompatibilityDiagnostic[];
  /** A note shown under the Built-in column, below the ctrlyoke server. */
  builtInFootnote?: React.ReactNode;
}> = ({
  controlId,
  value,
  onChange,
  defaultLabel = "Default",
  showDefault = true,
  inheritedValue,
  fillHeight = false,
  diagnostics = [],
  builtInFootnote,
}) => {
  const managedServers = useMcpManagerStore((state) => state.managedServers);
  const isLoadingManagedServers = useMcpManagerStore(
    (state) => state.isLoadingRegistry
  );
  const requestServers = useMcpManagerStore((state) => state.requestServers);
  const hasRegistryErrors = useMcpManagerStore(
    (state) => state.registryErrors.length > 0
  );

  const globalSettingsOpen = useUiStore((state) => state.globalSettingsOpen);
  const toggleGlobalSettings = useUiStore(
    (state) => state.toggleGlobalSettings
  );
  const setGlobalSettingsTab = useUiStore(
    (state) => state.setGlobalSettingsTab
  );

  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (managedServers === undefined && !isLoadingManagedServers) {
      requestServers();
    }
  }, [isLoadingManagedServers, managedServers, requestServers]);

  const mode: typeof INHERIT_DEFAULT_OPTION | "custom" =
    showDefault && value === undefined ? INHERIT_DEFAULT_OPTION : "custom";

  const currentArray = useMemo(
    () => (Array.isArray(value) ? value : []),
    [value]
  );
  const inheritedArray = useMemo(
    () => (Array.isArray(inheritedValue) ? inheritedValue : []),
    [inheritedValue]
  );

  const ctrlyokeEnabled = hasCtrlYoke(currentArray);
  const ctrlyokeConfig = getCtrlYokeConfig(currentArray);
  const ctrlyokeDeniedTools = ctrlyokeConfig?.deniedTools ?? [];
  const serverEntries = getNonCtrlYokeEntries(currentArray);

  const managedServersById = useMemo(
    () => new Map((managedServers ?? []).map((server) => [server.id, server])),
    [managedServers]
  );

  const currentRows = useMemo(
    () => buildListedServers(currentArray, managedServers, hasRegistryErrors),
    [currentArray, managedServers, hasRegistryErrors]
  );
  const inheritedRows = useMemo(
    () => buildListedServers(inheritedArray, managedServers, hasRegistryErrors),
    [inheritedArray, managedServers, hasRegistryErrors]
  );

  useEffect(() => {
    const activeRows =
      mode === INHERIT_DEFAULT_OPTION ? inheritedRows : currentRows;
    if (expandedId && !activeRows.some((row) => row.id === expandedId)) {
      setExpandedId(null);
    }
  }, [currentRows, expandedId, inheritedRows, mode]);

  const handleModeChange = (
    newMode: typeof INHERIT_DEFAULT_OPTION | "custom"
  ) => {
    if (newMode === INHERIT_DEFAULT_OPTION) {
      onChange(undefined);
      return;
    }

    onChange(["ctrlyoke"]);
  };

  const handleCtrlYokeToggle = () => {
    onChange(buildArray(!ctrlyokeEnabled, ctrlyokeDeniedTools, serverEntries));
  };

  const handleCtrlYokeToolToggle = (toolId: string) => {
    const isDenied = ctrlyokeDeniedTools.includes(toolId);
    const nextDenied = isDenied
      ? ctrlyokeDeniedTools.filter((tool) => tool !== toolId)
      : [...ctrlyokeDeniedTools, toolId];

    onChange(buildArray(ctrlyokeEnabled, nextDenied, serverEntries));
  };

  const handleToggleServer = (serverId: string) => {
    const isEnabled = serverEntries.some((entry) =>
      isMatchingServerEntry(entry, serverId)
    );

    if (isEnabled) {
      onChange(
        buildArray(
          ctrlyokeEnabled,
          ctrlyokeDeniedTools,
          serverEntries.filter(
            (entry) => !isMatchingServerEntry(entry, serverId)
          )
        )
      );
      return;
    }

    const managedServer = managedServersById.get(serverId);
    if (!managedServer) return;

    onChange(
      buildArray(ctrlyokeEnabled, ctrlyokeDeniedTools, [
        ...serverEntries.filter(
          (entry) => !isMatchingServerEntry(entry, serverId)
        ),
        managedServer.config,
      ])
    );
  };

  const handleManageServers = () => {
    setGlobalSettingsTab("mcpmanager");
    if (!globalSettingsOpen) {
      toggleGlobalSettings();
    }
  };

  return (
    <div
      id={controlId}
      className={`flex min-w-0 flex-col gap-2${fillHeight ? " flex-1 min-h-0" : ""}`}
    >
      <FieldDiagnostic
        id="mcp-filtering-diagnostic"
        diagnostics={diagnostics.map((diagnostic) =>
          toFieldDiagnostic(diagnostic)
        )}
      />
      {showDefault && (
        <div className="flex gap-1">
          {([INHERIT_DEFAULT_OPTION, "custom"] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => handleModeChange(option)}
              className={`rounded-sm border px-2 py-0.5 text-xs transition-colors ${
                mode === option
                  ? "border-btn-bg bg-btn-bg text-btn-fg"
                  : "border-panel-border bg-transparent text-description-fg hover:border-focus-border hover:text-foreground"
              }`}
            >
              {option === INHERIT_DEFAULT_OPTION ? defaultLabel : "Custom"}
            </button>
          ))}
        </div>
      )}

      {mode === INHERIT_DEFAULT_OPTION ? (
        <div className="opacity-80">
          <McpServersPanel
            value={inheritedValue}
            rows={inheritedRows}
            ctrlyokeEnabled={hasCtrlYoke(inheritedArray)}
            ctrlyokeDeniedTools={
              getCtrlYokeConfig(inheritedArray)?.deniedTools ?? []
            }
            expandedId={expandedId}
            onExpandedIdChange={setExpandedId}
            readOnly={true}
            fillHeight={fillHeight}
            isLoadingManagedServers={isLoadingManagedServers}
            managedServers={managedServers}
            onManageServers={handleManageServers}
            builtInFootnote={builtInFootnote}
          />
        </div>
      ) : (
        <McpServersPanel
          value={value}
          rows={currentRows}
          ctrlyokeEnabled={ctrlyokeEnabled}
          ctrlyokeDeniedTools={ctrlyokeDeniedTools}
          onToggleCtrlYoke={handleCtrlYokeToggle}
          onToggleCtrlYokeTool={handleCtrlYokeToolToggle}
          onToggleServer={handleToggleServer}
          expandedId={expandedId}
          onExpandedIdChange={setExpandedId}
          readOnly={false}
          fillHeight={fillHeight}
          isLoadingManagedServers={isLoadingManagedServers}
          managedServers={managedServers}
          onManageServers={handleManageServers}
          builtInFootnote={builtInFootnote}
        />
      )}
    </div>
  );
};

/** Build a human-readable inherit label for an mcpServers array from workflow/global settings */
export function buildMcpDefaultLabel(servers: McpServersValue): string {
  const entries = Array.isArray(servers) ? servers : [];
  if (entries.length === 0) return "Inherit (None)";
  return "Inherit (Custom)";
}
