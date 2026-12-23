import { isRecord as isPlainObject } from "../utils/JsonTypeGuards";
import { createHash } from "crypto";
import {
  CTRLYOKE_SETTINGS_DEFAULTS,
  type PartialCtrlYokeSettings,
} from "../types/CtrlYokeSettings";
import type { McpServerConfig } from "../types/CtrlYokeTypes";
import type { WithheldWorkspaceSetting } from "../types/WebviewMessageTypes";
import type { ToolPermissionConfig } from "../types/ExecutionPropertyTypes";
import { isToolPermissionConfigNoWiderThan } from "../utils/ToolPermissionUtils";
import {
  WORKTREE_DIRECTORY_VALUE_KINDS,
  PERMISSION_CAPABILITY_KEYS,
  SANDBOX_MODE_ORDER,
  SETTING_PATHS,
  TRUST_DECISIONS,
  TRUSTED_EXTERNAL_ROOTS_ALL,
  WITHHELD_SETTING_STATES,
  WORKSPACE_MCP_REGISTRY_TRUST_PATH,
  isRankNoWiderThan,
} from "../types/DashboardConstants";

type WorkspaceTrustDecision =
  (typeof TRUST_DECISIONS)[keyof typeof TRUST_DECISIONS];

/** Settings whose withheld values are tracked per named map entry. */
const WITHHELD_MAP_SETTING_PATHS = [
  SETTING_PATHS.CONDITION_PRESETS,
  SETTING_PATHS.STEP_PRESETS,
  SETTING_PATHS.WORKTREE_PRESETS,
] as const;

function withheldMapPathOf(settingPath: string): string | undefined {
  return WITHHELD_MAP_SETTING_PATHS.find((candidate) =>
    settingPath.startsWith(`${candidate}.`)
  );
}

function withheldStateOf(
  decision: WorkspaceTrustDecision | undefined
): WithheldWorkspaceSetting["state"] {
  return decision === TRUST_DECISIONS.DENY
    ? WITHHELD_SETTING_STATES.DENIED
    : WITHHELD_SETTING_STATES.PENDING;
}
import { stableStringify } from "../utils/StableJson";
import { escapeUntrustedDisplayText } from "../utils/EscapeUntrustedDisplayText";
import { classifyWorktreeDirectoryValue } from "../utils/WorktreeConfigShape";
import { isLoopbackBindAddress } from "../utils/NetworkUtils";
import { normalizePublicHostname } from "../utils/ServerPublicHostname";
import { ExternalRootsTrustStore } from "./ExternalRootsTrustStore";

/**
 * One workspace-scoped sensitive value that needs a user decision.
 * A workspace only *requests* these values; they take effect only after a
 * user-local allow decision in `WorkspaceSettingsTrustStore`. The
 * fingerprint covers the whole value, so a later commit that changes it is a
 * new request and is asked about again.
 */
export interface WorkspaceSensitiveSettingRequest {
  /** Setting path the value came from, or `WORKSPACE_MCP_REGISTRY_TRUST_PATH`. */
  settingPath: string;
  /** Stable hash of the requested value. */
  fingerprint: string;
  /** One-line, human-readable description for approval prompts. */
  summary: string;
  /** Complete readable value covered by the approval decision. */
  detail: string;
}

/**
 * How a sensitive setting is shaped:
 * - `value`: one leaf, approved as a whole.
 * - `map`: every key of an object is its own leaf (`defaults.additionalArgs`
 *   is keyed by harness).
 * - `entries`: each array entry is approved on its own, so approving one
 *   hook does not approve a hook added beside it later.
 */
const SENSITIVE_SETTING_SHAPES = {
  VALUE: "value",
  MAP: "map",
  ENTRIES: "entries",
} as const;

type SensitiveSettingShape =
  (typeof SENSITIVE_SETTING_SHAPES)[keyof typeof SENSITIVE_SETTING_SHAPES];

interface SensitiveSettingDescriptor {
  path: string;
  shape: SensitiveSettingShape;
  /** Whether a leaf value / array entry needs a trust decision. */
  isSensitive: (value: unknown) => boolean;
  /**
   * `value` shape only: whether the user's own setting already grants what
   * the workspace value asks for, so it needs no approval. Defaults to the
   * two values being identical.
   */
  isCoveredByUser?: (
    workspaceValue: unknown,
    userValue: unknown,
    userSettings: PartialCtrlYokeSettings
  ) => boolean;
  /** Approval-prompt text for a value, when the generic JSON would hide what matters. */
  summarize?: (value: unknown) => string;
  /** Optional concise label for approval prompts. */
  summaryLabel?: string;
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function identicalToUser(workspaceValue: unknown, userValue: unknown): boolean {
  return valuesEqual(workspaceValue, userValue);
}

function isPresent(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/**
 * Layer one scope's `toolPermissions` value over the effective value below
 * it, the way `CtrlYokeConfigService`'s merge does: `null` replaces, an
 * object merges per key (arrays replace), and an object over `null` merges
 * onto the shipped default.
 */
function layerToolPermissions(
  base: ToolPermissionConfig | null,
  value: unknown
): ToolPermissionConfig | null {
  if (value === undefined) return base;
  if (!isPlainObject(value)) return null;
  const defined = Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  );
  return {
    ...(base ?? CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions!),
    ...defined,
  } as ToolPermissionConfig;
}

/**
 * A workspace may narrow tool permissions freely; only a value that could let
 * a harness do more without asking than the user's own setting (or the
 * shipped default) needs approval.
 */
function toolPermissionsCoveredByUser(
  workspaceValue: unknown,
  userValue: unknown
): boolean {
  const userEffective = layerToolPermissions(
    CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions,
    userValue
  );
  return isToolPermissionConfigNoWiderThan(
    layerToolPermissions(userEffective, workspaceValue),
    userEffective
  );
}

/**
 * Lead with the mode: the generic sorted JSON puts `mode` last, where a long
 * allow-list would truncate it out of the prompt.
 */
function summarizeToolPermissions(value: unknown): string {
  if (!isPlainObject(value)) {
    return "null (use each harness's own permission settings)";
  }
  const mode = typeof value.mode === "string" ? value.mode : "inherited mode";
  const lists = [
    PERMISSION_CAPABILITY_KEYS.ALLOWED_TOOLS,
    PERMISSION_CAPABILITY_KEYS.DENIED_TOOLS,
  ]
    .filter((key) => Array.isArray(value[key]))
    .map((key) => `${key} ${stableStringify(value[key])}`);
  return summarizeValue([mode, ...lists].join(", "));
}

/** A stdio MCP server names a command; registry IDs and URL servers do not. */
function isStdioMcpServer(value: unknown): boolean {
  return isPlainObject(value) && isNonEmptyString(value.command);
}

/** The setup command of a worktree object value, if it names one. */
function worktreeSetupCommand(value: unknown): string | undefined {
  return isPlainObject(value) && isNonEmptyString(value.setup)
    ? (value.setup as string)
    : undefined;
}

/**
 * Only the setup command can launch anything. `true`, a branch shorthand, or
 * an object without `setup` apply without approval.
 */
function hasWorktreeSetupCommand(value: unknown): boolean {
  return worktreeSetupCommand(value) !== undefined;
}

function worktreeDirectoryPath(value: unknown): string | undefined {
  if (!isPlainObject(value) || !isNonEmptyString(value.directory))
    return undefined;
  const directory = (value.directory as string).trim();
  return classifyWorktreeDirectoryValue(directory) ===
    WORKTREE_DIRECTORY_VALUE_KINDS.PATH
    ? directory
    : undefined;
}

function isSensitiveWorktreeDefault(value: unknown): boolean {
  return (
    hasWorktreeSetupCommand(value) ||
    worktreeDirectoryPath(value) !== undefined ||
    (isPlainObject(value) &&
      typeof value.directory === "string" &&
      value.directory.includes("{{"))
  );
}

/**
 * The user's own value already runs the same setup command, so the workspace
 * changing only mode, branch, base, merge or keep asks nothing new.
 */
function worktreeSetupCoveredByUser(
  workspaceValue: unknown,
  userValue: unknown
): boolean {
  const placeholderDirectory = (value: unknown) =>
    isPlainObject(value) &&
    typeof value.directory === "string" &&
    value.directory.includes("{{")
      ? value.directory
      : undefined;
  return (
    worktreeSetupCommand(workspaceValue) === worktreeSetupCommand(userValue) &&
    worktreeDirectoryPath(workspaceValue) ===
      worktreeDirectoryPath(userValue) &&
    placeholderDirectory(workspaceValue) === placeholderDirectory(userValue)
  );
}

function rankedSettingCoveredByUser(
  order: readonly (string | readonly string[])[],
  workspaceValue: unknown,
  userValue: unknown,
  defaultValue: string
): boolean {
  return isRankNoWiderThan(order, workspaceValue, userValue ?? defaultValue);
}

/** Most contained first: on, then the harness's own settings, then off. */
const SANDBOX_CONTAINMENT_ORDER: readonly unknown[] = [true, null, false];

/**
 * A workspace `defaults.sandbox` applies without asking when it is at least
 * as contained as the user's effective value (the shipped `false` when unset).
 */
function sandboxCoveredByUser(workspace: unknown, user: unknown): boolean {
  const workspaceRank = SANDBOX_CONTAINMENT_ORDER.indexOf(workspace);
  const userRank = SANDBOX_CONTAINMENT_ORDER.indexOf(
    user === undefined ? CTRLYOKE_SETTINGS_DEFAULTS.defaults.sandbox : user
  );
  return workspaceRank >= 0 && userRank >= 0 && workspaceRank <= userRank;
}

function trustedExternalRootsCoveredByUser(
  workspace: unknown,
  user: unknown,
  userSettings: PartialCtrlYokeSettings
): boolean {
  if (workspace === null) return true;
  const userDefault = user;
  if (workspace === TRUSTED_EXTERNAL_ROOTS_ALL)
    return (
      userDefault === undefined || userDefault === TRUSTED_EXTERNAL_ROOTS_ALL
    );
  if (
    !Array.isArray(workspace) ||
    !workspace.every((root) => typeof root === "string")
  )
    return false;
  if (workspace.length === 0) return true;
  if (Array.isArray(userDefault)) {
    const granted = new Set(
      userDefault
        .filter((root): root is string => typeof root === "string")
        .map(ExternalRootsTrustStore.canonicalizeRoot)
    );
    return workspace.every((root) =>
      granted.has(ExternalRootsTrustStore.canonicalizeRoot(root))
    );
  }
  if (userDefault !== undefined && userDefault !== TRUSTED_EXTERNAL_ROOTS_ALL)
    return false;
  const permissions = userSettings.permissions?.trustedExternalRoots;
  if (!Array.isArray(permissions)) return false;
  const granted = new Set(
    permissions
      .filter((root): root is string => typeof root === "string")
      .map(ExternalRootsTrustStore.canonicalizeRoot)
  );
  return workspace.every((root) =>
    granted.has(ExternalRootsTrustStore.canonicalizeRoot(root))
  );
}

function summarizeTrustedExternalRoots(value: unknown): string {
  if (value === TRUSTED_EXTERNAL_ROOTS_ALL) return "all trusted folders";
  if (Array.isArray(value))
    return `folder paths: ${value.map(String).join(", ")}`;
  return summarizeValue(value);
}

/** Lead with the command; the generic sorted JSON can truncate it away. */
function summarizeWorktreeSetup(value: unknown): string {
  const details = [
    worktreeSetupCommand(value)
      ? `setup command ${worktreeSetupCommand(value)}`
      : undefined,
    worktreeDirectoryPath(value)
      ? `directory path ${worktreeDirectoryPath(value)}`
      : undefined,
  ].filter(Boolean);
  return summarizeValue(details.join(", "));
}

/**
 * Workspace settings that can make ctrlyoke launch a program. Each one is
 * honored from `.ctrlyoke/settings.json` only after the user approves that
 * exact value for that workspace:
 * - the shell for the dashboard terminal and every inline script;
 * - extra harness CLI flags (e.g. `--settings` can inject harness hooks);
 * - hook commands and stdio MCP server commands attached to every step;
 * - default end/pre-conditions, which are scripts run on every step;
 * - default tool permissions wider than the user's, which let every step's
 *   harness run programs without asking;
 * - default external roots that give agents folders the user's default does
 *   not already grant;
 * - a default worktree with a setup command, which runs whenever a workflow
 *   that omits `worktree` creates its worktree.
 */
const SENSITIVE_WORKSPACE_SETTINGS: readonly SensitiveSettingDescriptor[] = [
  {
    path: SETTING_PATHS.SERVER_AUTO_START,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: (value) => value === true,
    isCoveredByUser: (workspace, user) => workspace === true && user === true,
    summaryLabel: "Start hosted server automatically",
    summarize: () => "enabled",
  },
  {
    path: SETTING_PATHS.SERVER_BIND_ADDRESS,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: (value) =>
      typeof value === "string" && !isLoopbackBindAddress(value),
    isCoveredByUser: identicalToUser,
    summaryLabel: "Hosted server bind address",
    summarize: summarizeValue,
  },
  {
    path: SETTING_PATHS.SERVER_PUBLIC_HOSTNAME,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: isNonEmptyString,
    isCoveredByUser: (workspace, user) => {
      if (typeof workspace !== "string" || typeof user !== "string") {
        return false;
      }
      const normalizedWorkspace = normalizePublicHostname(workspace);
      return (
        normalizedWorkspace !== null &&
        normalizedWorkspace === normalizePublicHostname(user)
      );
    },
    summaryLabel: "Hosted server public hostname",
    summarize: summarizeValue,
  },
  {
    path: SETTING_PATHS.SERVER_TLS_ENABLED,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: (value) => value === false,
    isCoveredByUser: (_workspace, user) => user !== true,
    summaryLabel: "Hosted server HTTPS",
    summarize: () => "disabled",
  },
  {
    path: SETTING_PATHS.SERVER_TLS_CERT_PATH,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: isNonEmptyString,
    isCoveredByUser: identicalToUser,
    summaryLabel: "Hosted server TLS certificate path",
    summarize: summarizeValue,
  },
  {
    path: SETTING_PATHS.SERVER_TLS_KEY_PATH,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: isNonEmptyString,
    isCoveredByUser: identicalToUser,
    summaryLabel: "Hosted server TLS private key path",
    summarize: summarizeValue,
  },
  {
    path: SETTING_PATHS.TERMINAL_SHELL_EXECUTABLE,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: isNonEmptyString,
  },
  {
    path: SETTING_PATHS.DEFAULTS_ADDITIONAL_ARGS,
    shape: SENSITIVE_SETTING_SHAPES.MAP,
    isSensitive: isNonEmptyString,
  },
  {
    path: SETTING_PATHS.DEFAULTS_HOOKS,
    shape: SENSITIVE_SETTING_SHAPES.ENTRIES,
    isSensitive: isPresent,
    summarize: summarizeProgramValue,
  },
  {
    path: SETTING_PATHS.DEFAULTS_MCP_SERVERS,
    shape: SENSITIVE_SETTING_SHAPES.ENTRIES,
    isSensitive: isStdioMcpServer,
    summarize: summarizeProgramValue,
  },
  {
    path: SETTING_PATHS.WORKTREE_PRESETS,
    shape: SENSITIVE_SETTING_SHAPES.MAP,
    isSensitive: isPresent,
    summarize: (value) =>
      summarizeValue(isPlainObject(value) ? value.setup : value),
  },
  {
    path: SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: (value) => Array.isArray(value) && value.length > 0,
  },
  {
    path: SETTING_PATHS.DEFAULTS_STEP_PRESETS,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: (value) => Array.isArray(value) && value.length > 0,
  },
  {
    path: SETTING_PATHS.CONDITION_PRESETS,
    shape: SENSITIVE_SETTING_SHAPES.MAP,
    isSensitive: isPresent,
    summarize: (value) =>
      summarizeValue(isPlainObject(value) ? value.script : value),
  },
  {
    // Presets can queue prompts, scripts, and sub-workflows by name.
    path: SETTING_PATHS.STEP_PRESETS,
    shape: SENSITIVE_SETTING_SHAPES.MAP,
    isSensitive: isPresent,
    summarize: summarizeValue,
  },
  {
    path: SETTING_PATHS.DEFAULTS_CONDITIONS,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: (value) => Array.isArray(value) && value.length > 0,
  },
  {
    path: SETTING_PATHS.DEFAULTS_END_CONDITION,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: isPresent,
  },
  {
    path: SETTING_PATHS.DEFAULTS_PRE_CONDITION,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: isPresent,
  },
  {
    path: SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    // `null` is meaningful here: it defers to the harness's own config.
    isSensitive: (value) => value !== undefined,
    isCoveredByUser: toolPermissionsCoveredByUser,
    summarize: summarizeToolPermissions,
  },
  {
    path: SETTING_PATHS.DEFAULTS_TRUSTED_EXTERNAL_ROOTS,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: (value) =>
      value !== undefined &&
      value !== null &&
      !(Array.isArray(value) && value.length === 0),
    isCoveredByUser: trustedExternalRootsCoveredByUser,
    summarize: summarizeTrustedExternalRoots,
    summaryLabel: "Folders agents get by default",
  },
  {
    path: SETTING_PATHS.DEFAULTS_SANDBOX,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    // `null` is meaningful here: it hands the sandbox to the harness's settings.
    isSensitive: (value) => value !== undefined,
    isCoveredByUser: sandboxCoveredByUser,
    summarize: summarizeValue,
    summaryLabel: "Default sandbox",
  },
  {
    path: SETTING_PATHS.DEFAULTS_SANDBOX_MODE,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: isPresent,
    isCoveredByUser: (workspace, user) =>
      rankedSettingCoveredByUser(
        SANDBOX_MODE_ORDER,
        workspace,
        user,
        CTRLYOKE_SETTINGS_DEFAULTS.defaults.sandboxMode
      ),
    summarize: summarizeValue,
    summaryLabel: "Default sandbox mode",
  },
  {
    path: SETTING_PATHS.DEFAULTS_WORKTREE,
    shape: SENSITIVE_SETTING_SHAPES.VALUE,
    isSensitive: isSensitiveWorktreeDefault,
    isCoveredByUser: worktreeSetupCoveredByUser,
    summarize: summarizeWorktreeSetup,
  },
];

function fingerprintOf(value: unknown): string {
  return createHash("sha256")
    .update(stableStringify(value))
    .digest("hex")
    .slice(0, 32);
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right);
}

const MAX_SUMMARY_VALUE_LENGTH = 160;

function summarizeValue(value: unknown): string {
  const text = typeof value === "string" ? value : stableStringify(value);
  return text.length > MAX_SUMMARY_VALUE_LENGTH
    ? `${text.slice(0, MAX_SUMMARY_VALUE_LENGTH - 1)}…`
    : text;
}

const PROGRAM_ENV_FIELD = "env";
const PROGRAM_FIELD_ORDER = ["command", "args", PROGRAM_ENV_FIELD] as const;

/** Pretty-print complete values, putting executable details before metadata. */
function formatSensitiveValue(value: unknown): string {
  if (Array.isArray(value) && value.every((root) => typeof root === "string")) {
    return value.length === 0
      ? "[]"
      : value
          .map(
            (root) =>
              `- ${escapeUntrustedDisplayText(root, { escapeNewlines: true })}`
          )
          .join("\n");
  }
  if (typeof value === "string")
    return escapeUntrustedDisplayText(value, { escapeNewlines: true });
  if (!isPlainObject(value))
    return JSON.stringify(value, null, 2) ?? String(value);

  const entries = Object.entries(value);
  const ordered = [
    ...PROGRAM_FIELD_ORDER.flatMap((key) =>
      entries.filter(([entryKey]) => entryKey === key)
    ),
    ...entries
      .filter(
        ([key]) =>
          !PROGRAM_FIELD_ORDER.includes(
            key as (typeof PROGRAM_FIELD_ORDER)[number]
          )
      )
      .sort(([left], [right]) => left.localeCompare(right)),
  ];
  const lines = ordered.map(([key, item]) => {
    if (key === PROGRAM_ENV_FIELD && isPlainObject(item)) {
      return `  env: ${Object.entries(item)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(
          ([envKey, envValue]) =>
            `${escapeUntrustedDisplayText(envKey, { escapeNewlines: true })}=${escapeUntrustedDisplayText(String(envValue), { escapeNewlines: true })}`
        )
        .join("\n       ")}`;
    }
    const rendered = JSON.stringify(item, null, 2) ?? String(item);
    return `  ${key}: ${rendered.replace(/\n/g, "\n  ")}`;
  });
  return `{\n${lines.join(",\n")}\n}`;
}

function summarizeProgramValue(value: unknown): string {
  const command =
    isPlainObject(value) && typeof value.command === "string"
      ? `command: ${value.command}`
      : summarizeValue(value);
  return summarizeValue(command);
}

function createRequest(
  settingPath: string,
  value: unknown,
  label: string = settingPath,
  valueText: string = summarizeValue(value)
): WorkspaceSensitiveSettingRequest {
  return {
    settingPath,
    fingerprint: fingerprintOf(value),
    summary: escapeUntrustedDisplayText(`${label}: ${valueText}`, {
      escapeNewlines: true,
    }),
    detail: escapeUntrustedDisplayText(formatSensitiveValue(value)),
  };
}

/** Create a request for one descriptor leaf, using its own summary if any. */
function createDescriptorRequest(
  descriptor: SensitiveSettingDescriptor,
  settingPath: string,
  value: unknown
): WorkspaceSensitiveSettingRequest {
  return createRequest(
    settingPath,
    value,
    descriptor.summaryLabel ?? settingPath,
    descriptor.summarize?.(value)
  );
}

/** Stable identifier of a request, unique within one workspace. */
export function workspaceSensitiveSettingRequestKey(
  request: Pick<WorkspaceSensitiveSettingRequest, "settingPath" | "fingerprint">
): string {
  return `${request.settingPath}␟${request.fingerprint}`;
}

function getAtPath(settings: unknown, settingPath: string): unknown {
  let current: unknown = settings;
  for (const part of settingPath.split(".")) {
    if (!isPlainObject(current)) return undefined;
    current = current[part];
  }
  return current;
}

function setAtPath(
  settings: Record<string, unknown>,
  settingPath: string,
  value: unknown
): void {
  const parts = settingPath.split(".");
  let current = settings;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (!isPlainObject(next)) return;
    // Copy on the way down so the caller's (cached) settings never change.
    current[part] = { ...next };
    current = current[part] as Record<string, unknown>;
  }
  const leaf = parts[parts.length - 1]!;
  if (value === undefined) {
    delete current[leaf];
  } else {
    current[leaf] = value;
  }
}

function isValueCoveredByUser(
  descriptor: SensitiveSettingDescriptor,
  workspaceValue: unknown,
  userValue: unknown,
  userSettings: PartialCtrlYokeSettings
): boolean {
  return (
    descriptor.isCoveredByUser ??
    ((workspace, user) => valuesEqual(workspace, user))
  )(workspaceValue, userValue, userSettings);
}

/** Visit every sensitive leaf/entry of a workspace settings object. */
function forEachSensitiveValue(
  workspace: PartialCtrlYokeSettings,
  user: PartialCtrlYokeSettings,
  visit: (
    request: WorkspaceSensitiveSettingRequest,
    autoApproved: boolean
  ) => void
): void {
  for (const descriptor of SENSITIVE_WORKSPACE_SETTINGS) {
    const workspaceValue = getAtPath(workspace, descriptor.path);
    const userValue = getAtPath(user, descriptor.path);
    if (workspaceValue === undefined) continue;

    if (descriptor.shape === SENSITIVE_SETTING_SHAPES.VALUE) {
      if (descriptor.isSensitive(workspaceValue)) {
        visit(
          createDescriptorRequest(descriptor, descriptor.path, workspaceValue),
          isValueCoveredByUser(descriptor, workspaceValue, userValue, user)
        );
      }
      continue;
    }

    if (descriptor.shape === SENSITIVE_SETTING_SHAPES.MAP) {
      if (!isPlainObject(workspaceValue)) continue;
      for (const [key, value] of Object.entries(workspaceValue)) {
        if (!descriptor.isSensitive(value)) continue;
        const leafPath = `${descriptor.path}.${key}`;
        visit(
          createDescriptorRequest(descriptor, leafPath, value),
          valuesEqual(
            value,
            isPlainObject(userValue) ? userValue[key] : undefined
          )
        );
      }
      continue;
    }

    if (!Array.isArray(workspaceValue)) continue;
    const userEntries = Array.isArray(userValue) ? userValue : [];
    for (const entry of workspaceValue) {
      if (!descriptor.isSensitive(entry)) continue;
      visit(
        createDescriptorRequest(descriptor, descriptor.path, entry),
        userEntries.some((userEntry) => valuesEqual(entry, userEntry))
      );
    }
  }
}

/**
 * Every sensitive value the workspace settings request that is not already
 * identical to the user's own setting. A value the user configured
 * themselves needs no second approval just because the workspace repeats it.
 */
export function collectWorkspaceSensitiveSettingRequests(
  workspace: PartialCtrlYokeSettings,
  user: PartialCtrlYokeSettings
): WorkspaceSensitiveSettingRequest[] {
  const requests: WorkspaceSensitiveSettingRequest[] = [];
  const seen = new Set<string>();
  forEachSensitiveValue(workspace, user, (request, autoApproved) => {
    const key = workspaceSensitiveSettingRequestKey(request);
    if (autoApproved || seen.has(key)) return;
    seen.add(key);
    requests.push(request);
  });
  return requests;
}

/**
 * Return a copy of `workspace` with every sensitive value `isAllowed`
 * rejects removed, so the user/default value applies instead. An `entries`
 * array emptied by the filter is removed entirely rather than left as `[]`,
 * which would otherwise replace (and so erase) the user's own list.
 */
export function removeUntrustedWorkspaceSensitiveSettings(
  workspace: PartialCtrlYokeSettings,
  user: PartialCtrlYokeSettings,
  isAllowed: (request: WorkspaceSensitiveSettingRequest) => boolean
): PartialCtrlYokeSettings {
  const result = { ...workspace } as Record<string, unknown>;
  for (const descriptor of SENSITIVE_WORKSPACE_SETTINGS) {
    const workspaceValue = getAtPath(result, descriptor.path);
    if (workspaceValue === undefined) continue;
    const userValue = getAtPath(user, descriptor.path);
    const keep = (path: string, value: unknown, autoApproved: boolean) =>
      !descriptor.isSensitive(value) ||
      autoApproved ||
      isAllowed(createRequest(path, value));

    if (descriptor.shape === SENSITIVE_SETTING_SHAPES.VALUE) {
      if (
        !keep(
          descriptor.path,
          workspaceValue,
          isValueCoveredByUser(descriptor, workspaceValue, userValue, user)
        )
      ) {
        setAtPath(result, descriptor.path, undefined);
      }
      continue;
    }

    if (descriptor.shape === SENSITIVE_SETTING_SHAPES.MAP) {
      if (!isPlainObject(workspaceValue)) continue;
      const kept = Object.fromEntries(
        Object.entries(workspaceValue).filter(([key, value]) =>
          keep(
            `${descriptor.path}.${key}`,
            value,
            valuesEqual(
              value,
              isPlainObject(userValue) ? userValue[key] : undefined
            )
          )
        )
      );
      if (Object.keys(kept).length !== Object.keys(workspaceValue).length) {
        setAtPath(
          result,
          descriptor.path,
          Object.keys(kept).length > 0 ? kept : undefined
        );
      }
      continue;
    }

    if (!Array.isArray(workspaceValue)) continue;
    const userEntries = Array.isArray(userValue) ? userValue : [];
    const kept = workspaceValue.filter((entry) =>
      keep(
        descriptor.path,
        entry,
        userEntries.some((userEntry) => valuesEqual(entry, userEntry))
      )
    );
    if (kept.length !== workspaceValue.length) {
      setAtPath(result, descriptor.path, kept.length > 0 ? kept : undefined);
    }
  }
  return result as PartialCtrlYokeSettings;
}

/** Return entries removed by the workspace trust filter for one setting path. */
export function getWithheldWorkspaceSensitiveEntries(
  workspace: PartialCtrlYokeSettings,
  user: PartialCtrlYokeSettings,
  settingPath: string,
  isAllowed: (request: WorkspaceSensitiveSettingRequest) => boolean
): unknown[] {
  const descriptor = SENSITIVE_WORKSPACE_SETTINGS.find(
    (candidate) =>
      candidate.path === settingPath &&
      candidate.shape === SENSITIVE_SETTING_SHAPES.ENTRIES
  );
  if (!descriptor) return [];

  const entries = getAtPath(workspace, descriptor.path);
  if (!Array.isArray(entries)) return [];
  const userEntries = getAtPath(user, descriptor.path);
  const userArray = Array.isArray(userEntries) ? userEntries : [];
  return entries.filter((entry) => {
    if (!descriptor.isSensitive(entry)) return false;
    const coveredByUser = userArray.some((userEntry) =>
      valuesEqual(entry, userEntry)
    );
    if (coveredByUser) return false;
    const request = createDescriptorRequest(descriptor, descriptor.path, entry);
    return !isAllowed(request);
  });
}

/** List withheld paths and map entry names without exposing their values. */
export function getWithheldWorkspaceSensitiveSettings(
  workspace: PartialCtrlYokeSettings,
  user: PartialCtrlYokeSettings,
  getDecision: (
    request: WorkspaceSensitiveSettingRequest
  ) => WorkspaceTrustDecision | undefined
): WithheldWorkspaceSetting[] {
  const withheld = new Map<string, WithheldWorkspaceSetting>();
  for (const request of collectWorkspaceSensitiveSettingRequests(
    workspace,
    user
  )) {
    const decision = getDecision(request);
    if (decision === TRUST_DECISIONS.ALLOW) continue;
    const state = withheldStateOf(decision);
    const mapPath = withheldMapPathOf(request.settingPath);
    if (mapPath) {
      const itemKey = `${mapPath}\u001f${state}`;
      let item = withheld.get(itemKey);
      if (!item) {
        item = { settingPath: mapPath, state, entryNames: [] };
        withheld.set(itemKey, item);
      }
      item.entryNames!.push(request.settingPath.slice(mapPath.length + 1));
      continue;
    }
    withheld.set(request.settingPath, {
      settingPath: request.settingPath,
      state,
    });
  }
  return [...withheld.values()].map((item) => ({
    ...item,
    ...(item.entryNames ? { entryNames: item.entryNames.sort() } : {}),
  }));
}

/** Value of a sensitive setting path; a map entry name may contain dots. */
function getSensitiveValueAt(root: unknown, settingPath: string): unknown {
  const mapPath = withheldMapPathOf(settingPath);
  if (!mapPath) return getAtPath(root, settingPath);
  const map = getAtPath(root, mapPath);
  return isPlainObject(map)
    ? map[settingPath.slice(mapPath.length + 1)]
    : undefined;
}

/**
 * The first withheld workspace value that writing `value` at `path` would
 * replace with something different, or undefined when the write keeps every
 * withheld value as it is.
 */
export function findWithheldWorkspaceReplacement(
  workspace: PartialCtrlYokeSettings,
  user: PartialCtrlYokeSettings,
  path: string,
  value: unknown,
  getDecision: (
    request: WorkspaceSensitiveSettingRequest
  ) => WorkspaceTrustDecision | undefined
): WithheldWorkspaceSetting | undefined {
  for (const request of collectWorkspaceSensitiveSettingRequests(
    workspace,
    user
  )) {
    const { settingPath } = request;
    // A write inside the withheld value (the dashboard edits
    // `defaults.toolPermissions.mode`, not the whole object) changes it too.
    const writesInside = path.startsWith(`${settingPath}.`);
    if (
      settingPath !== path &&
      !settingPath.startsWith(`${path}.`) &&
      !writesInside
    ) {
      continue;
    }
    const decision = getDecision(request);
    if (decision === TRUST_DECISIONS.ALLOW) continue;
    const [current, replacement] = writesInside
      ? [getAtPath(workspace, path), value]
      : [
          getSensitiveValueAt(workspace, settingPath),
          settingPath === path
            ? value
            : getSensitiveValueAt(value, settingPath.slice(path.length + 1)),
        ];
    if (!valuesEqual(current, replacement)) {
      return { settingPath, state: withheldStateOf(decision) };
    }
  }
  return undefined;
}

/**
 * Requests for workspace MCP registry entries that launch a command. A
 * workspace entry overrides a user entry with the same ID, so an unapproved
 * one could otherwise swap the command behind a server the user already
 * attaches. Entries identical to the user's own entry need no approval.
 */
export function collectWorkspaceMcpRegistryRequests(
  workspaceServers: readonly McpServerConfig[],
  userServers: readonly McpServerConfig[]
): WorkspaceSensitiveSettingRequest[] {
  return workspaceServers
    .filter(
      (server) =>
        isStdioMcpServer(server) &&
        !userServers.some(
          (userServer) =>
            userServer.id === server.id && valuesEqual(userServer, server)
        )
    )
    .map((server) =>
      createRequest(
        WORKSPACE_MCP_REGISTRY_TRUST_PATH,
        server,
        `MCP registry server "${server.id}"`,
        summarizeProgramValue(server)
      )
    );
}
