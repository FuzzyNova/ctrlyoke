/**
 * Shared constants for ctrlyoke Dashboard
 * SINGLE SOURCE OF TRUTH for all message types, states, and status values
 * Used by both TypeScript extension code AND JavaScript webview code
 */

import {
  CLAUDE_CLI_MODELS as MC_CLAUDE_CLI_MODELS,
  CLAUDE_CLI_MODEL_LABELS,
  CODEX_CLI_MODELS as MC_CODEX_CLI_MODELS,
  CODEX_CLI_MODEL_LABELS,
  ANTIGRAVITY_CLI_MODELS as MC_ANTIGRAVITY_CLI_MODELS,
  ANTIGRAVITY_CLI_MODEL_LABELS,
} from "../utils/ModelConstants";
import { antigravityFamilyModelOptions } from "../utils/AntigravityModelFamilies";
import type { DashboardHostActions } from "../core/HostPorts";

/** Node.js filesystem and process error codes used for flow control. */
export const NODE_ERROR_CODES = {
  EACCES: "EACCES",
  EADDRINUSE: "EADDRINUSE",
  EBUSY: "EBUSY",
  EEXIST: "EEXIST",
  EIO: "EIO",
  EISDIR: "EISDIR",
  ELOOP: "ELOOP",
  ENAMETOOLONG: "ENAMETOOLONG",
  ENOENT: "ENOENT",
  ENOSPC: "ENOSPC",
  ENOTDIR: "ENOTDIR",
  ENOTEMPTY: "ENOTEMPTY",
  EPERM: "EPERM",
  EPIPE: "EPIPE",
  EROFS: "EROFS",
  ESRCH: "ESRCH",
  ERR_WORKER_OUT_OF_MEMORY: "ERR_WORKER_OUT_OF_MEMORY",
  ETIMEDOUT: "ETIMEDOUT",
  EXDEV: "EXDEV",
} as const;

export type NodeErrorCode =
  (typeof NODE_ERROR_CODES)[keyof typeof NODE_ERROR_CODES];

/** VS Code's default files.watcherExclude patterns, shared by Node watchers. */
export const DEFAULT_FILE_WATCHER_EXCLUDES = [
  "**/node_modules/**",
  "**/.git/objects/**",
  "**/.git/subtree-cache/**",
  "**/.hg/store/**",
] as const;

/** Stable run-level codes for execution guardrail stops. */
export const GUARDRAIL_STOP_CODES = {
  QUEUE_SIZE_LIMIT: "queue-size-limit",
  WORKFLOW_TIME_LIMIT: "workflow-time-limit",
  PROMPT_TIMEOUT: "prompt-timeout",
} as const;

export type GuardrailStopCode =
  (typeof GUARDRAIL_STOP_CODES)[keyof typeof GUARDRAIL_STOP_CODES];

/** Stable codes for runs that ctrlyoke itself paused at a step boundary. */
export const PAUSE_REASON_CODES = {
  USAGE_GUARD: "usage-guard",
} as const;

export type PauseReasonCode =
  (typeof PAUSE_REASON_CODES)[keyof typeof PAUSE_REASON_CODES];

/** What the usage guard does with a prompt step before it dispatches. */
export const USAGE_GUARD_ACTIONS = {
  PROCEED: "proceed",
  PAUSE: "pause",
  FALL_BACK: "fall-back",
} as const;

export type UsageGuardAction =
  (typeof USAGE_GUARD_ACTIONS)[keyof typeof USAGE_GUARD_ACTIONS];

/** Host capability describing where interactive harness terminals are shown. */
export const INTERACTIVE_TERMINAL_MODES = {
  EMBEDDED_PTY: "embedded-pty",
  INHERIT_STDIO: "inherit-stdio",
} as const;

export type InteractiveTerminalMode =
  (typeof INTERACTIVE_TERMINAL_MODES)[keyof typeof INTERACTIVE_TERMINAL_MODES];

/** Runtime host that composed a hosted dashboard server. */
export const HOST_KINDS = {
  VSCODE: "vscode",
  STANDALONE: "standalone",
} as const;

export type HostKind = (typeof HOST_KINDS)[keyof typeof HOST_KINDS];

/** OS process signals used by CLI and harness shutdown paths. */
export const PROCESS_SIGNALS = {
  INTERRUPT: "SIGINT",
  TERMINATE: "SIGTERM",
  HANGUP: "SIGHUP",
  BREAK: "SIGBREAK",
  KILL: "SIGKILL",
} as const;

export type ProcessSignal =
  (typeof PROCESS_SIGNALS)[keyof typeof PROCESS_SIGNALS];

/** Outcomes returned by host actions invoked from shared workflow code. */
export const DASHBOARD_ACTION_RESULT_STATUSES = {
  OPENED: "opened",
  UNSUPPORTED: "unsupported",
  FAILED: "failed",
} as const;

/** Stable action identifiers used in scoped host-action replies. */
export const DASHBOARD_HOST_ACTIONS = {
  SELECT_FILE: "selectFile",
  APPEND_FILE: "appendFile",
  EDIT_FILE: "editFile",
  SHOW_OUTPUT: "showOutput",
  OPEN_GIT_CHANGE: "openGitChange",
  OPEN_WORKTREE: "openWorktree",
  VIEW_WORKTREE_DIFF: "viewWorktreeDiff",
  EXPORT_CONTENT_PREVIEW: "exportContentPreview",
  OPEN_VSCODE_MCP_BROWSER: "openVscodeMcpBrowser",
  ACTIVATE_OFFLINE_PRO: "activateOfflinePro",
  RELOAD_WINDOW: "reloadWindow",
  OPEN_WORKTREE_OWNER: "openWorktreeOwner",
  OPEN_WORKSPACE_FOLDER: "openWorkspaceFolder",
  OPEN_WEB_LINK: "openWebLink",
} as const;
export type DashboardHostAction =
  (typeof DASHBOARD_HOST_ACTIONS)[keyof typeof DASHBOARD_HOST_ACTIONS];

type OptionalDashboardHostAction = {
  [Key in keyof DashboardHostActions]-?: Pick<
    DashboardHostActions,
    Key
  > extends Required<Pick<DashboardHostActions, Key>>
    ? never
    : Key;
}[keyof DashboardHostActions];

/** Optional DashboardHostActions methods advertised to the dashboard client. */
export const DASHBOARD_HOST_CAPABILITIES = {
  openContentPreview: "openContentPreview",
  selectWorkspacePath: "selectWorkspacePath",
  chooseRunBundleLoad: "chooseRunBundleLoad",
  revealOutput: "revealOutput",
  focusDashboard: "focusDashboard",
  openFolderWindow: "openFolderWindow",
  pickWorkspaceFolder: "pickWorkspaceFolder",
  openGitDiff: "openGitDiff",
  revealInOs: "revealInOs",
  browseMcpGallery: "browseMcpGallery",
  reloadHost: "reloadHost",
  openWebLink: "openWebLink",
} as const satisfies Record<
  OptionalDashboardHostAction,
  OptionalDashboardHostAction
>;

export type DashboardHostCapability = OptionalDashboardHostAction;

/**
 * Capabilities whose effect appears on the host machine's own screen (a native
 * dialog, a VS Code window or view, the OS file manager). Only the VS Code panel
 * shares that screen; a hosted browser client — possibly a phone — would never
 * see the result, so these are withheld from it and the dashboard falls back to
 * its web-native equivalent (e.g. FileBrowserModal instead of a native picker).
 */
const HOST_SCREEN_CAPABILITIES: ReadonlySet<DashboardHostCapability> = new Set([
  DASHBOARD_HOST_CAPABILITIES.selectWorkspacePath,
  DASHBOARD_HOST_CAPABILITIES.chooseRunBundleLoad,
  DASHBOARD_HOST_CAPABILITIES.revealOutput,
  DASHBOARD_HOST_CAPABILITIES.focusDashboard,
  DASHBOARD_HOST_CAPABILITIES.openFolderWindow,
  DASHBOARD_HOST_CAPABILITIES.pickWorkspaceFolder,
  DASHBOARD_HOST_CAPABILITIES.openGitDiff,
  DASHBOARD_HOST_CAPABILITIES.revealInOs,
  DASHBOARD_HOST_CAPABILITIES.browseMcpGallery,
  DASHBOARD_HOST_CAPABILITIES.reloadHost,
  DASHBOARD_HOST_CAPABILITIES.openWebLink,
]);

/**
 * Derive the capabilities advertised to one client from the methods on the
 * actual host object. Clients other than the VS Code panel never receive
 * host-screen capabilities, even when the host implements them.
 */
export function getDashboardHostCapabilities(
  actions: Partial<Record<DashboardHostCapability, unknown>>,
  clientId: string = PANEL_CLIENT_ID
): DashboardHostCapability[] {
  const sharesHostScreen = clientId === PANEL_CLIENT_ID;
  return Object.values(DASHBOARD_HOST_CAPABILITIES).filter(
    (capability) =>
      typeof actions[capability] === "function" &&
      (sharesHostScreen || !HOST_SCREEN_CAPABILITIES.has(capability))
  );
}

/** How the dashboard asks the host to open a folder into a window with none. */
export const WORKSPACE_FOLDER_PICKERS = {
  /** The host's native folder chooser. */
  BROWSE: "browse",
  /** The host's recently opened folders and workspaces. */
  RECENT: "recent",
} as const;

export type WorkspaceFolderPicker =
  (typeof WORKSPACE_FOLDER_PICKERS)[keyof typeof WORKSPACE_FOLDER_PICKERS];

/** Native workspace-path chooser modes used by dashboard host actions. */
export const PATH_SELECTION_KINDS = {
  FILE: "file",
  FOLDER: "folder",
  SAVE: "save",
} as const;

/** User-facing titles shared by path-selection requests and VS Code pickers. */
export const PATH_SELECTION_TITLES = {
  LOAD_WORKFLOW: "Select a prompt file to load",
  APPEND_WORKFLOW: "Select a prompt file to append to queue",
  SUB_WORKFLOW_STEP_FILE: "Select the workflow file this step runs",
  IMPORT_OFFLINE_LICENSE: "Import Pro License File",
} as const;

/** URI scheme names used by platform adapters. */
export const URI_SCHEMES = {
  FILE: "file",
} as const;
import { formatUsageWindowLabel as formatSharedUsageWindowLabel } from "../utils/StatuslineFormat";
import type { ParallelGroupDefinition } from "./CtrlYokeTypes";

/** File formats supported when authoring workflows and templates. */
export const WORKFLOW_FILE_FORMATS = {
  YAML: "yaml",
  JSON: "json",
} as const;

/** Completion kinds shared by host-neutral helpers and dashboard clients. */
export const COMPLETION_ITEM_KINDS = {
  TEXT: 0,
  METHOD: 1,
  FUNCTION: 2,
  CONSTRUCTOR: 3,
  FIELD: 4,
  VARIABLE: 5,
  CLASS: 6,
  INTERFACE: 7,
  SYMBOL_MODULE: 8,
  MODULE: 9,
  PROPERTY: 9,
  UNIT: 10,
  VALUE: 11,
  ENUM: 12,
  SNIPPET: 14,
  COLOR: 15,
  FILE: 16,
  REFERENCE: 18,
  GENERIC_REFERENCE: 17,
  KEYWORD: 14,
  FOLDER: 18,
  ENUM_MEMBER: 19,
  CONSTANT: 20,
  STRUCT: 21,
  EVENT: 22,
  OPERATOR: 23,
  TYPE_PARAMETER: 24,
  USER: 25,
  ISSUE: 26,
} as const;

export type ProjectCompletionItemKind =
  (typeof COMPLETION_ITEM_KINDS)[keyof typeof COMPLETION_ITEM_KINDS];

export type WorkflowFileFormat =
  (typeof WORKFLOW_FILE_FORMATS)[keyof typeof WORKFLOW_FILE_FORMATS];

/** Environment variable names shared by ctrlyoke-managed child processes. */
export const CTRLYOKE_ENV_VARS = {
  WORKING_FILE: "CTRLYOKE_WORKING_FILE",
  STEP_TARGET: "CTRLYOKE_STEP_TARGET",
  STEP_START_HEAD: "CTRLYOKE_STEP_START_HEAD",
  NOTIFY_AWAITING_INPUT: "CTRLYOKE_NOTIFY_AWAITING_INPUT",
  HOOK_CONTEXT_FILE: "CTRLYOKE_HOOK_CONTEXT_FILE",
} as const;

/** Completion trigger discriminants shared by the extension host and webview. */
export const COMPLETION_TRIGGERS = {
  SLASH: "/",
  AT: "@",
  HASH: "#",
  TILDE: "~",
  DOLLAR: "$",
  BANG: "!",
  PATH: "path",
} as const;

/** Independent completion sources that can request results concurrently. */
export const COMPLETION_SOURCES = {
  CUSTOM: "custom",
  PATH: "path",
} as const;

export type CompletionSource =
  (typeof COMPLETION_SOURCES)[keyof typeof COMPLETION_SOURCES];

export type CompletionTrigger =
  (typeof COMPLETION_TRIGGERS)[keyof typeof COMPLETION_TRIGGERS];

/** Build modes consumed by the Vite webview configuration. */
export const BUILD_MODES = {
  PRODUCTION: "production",
} as const;

/** Standard JavaScript error names used by browser-facing async flows. */
export const ERROR_NAMES = {
  ABORT: "AbortError",
} as const;

/** Language IDs recognized by prompt-file completion and navigation providers. */
export const PROMPT_FILE_LANGUAGE_IDS = {
  JSON: WORKFLOW_FILE_FORMATS.JSON,
  JSONC: "jsonc",
  MARKDOWN: "markdown",
  PROMPT: "prompt",
  YAML: WORKFLOW_FILE_FORMATS.YAML,
  YML: "yml",
} as const;

/** Bases used when resolving workspace-relative prompt references. */
export const REFERENCE_PATH_BASES = {
  ABSOLUTE: "absolute",
  WORKFLOW: "workflow",
  NAMED_ROOT: "namedRoot",
  WORKSPACE: "workspace",
  SOURCE_RUNTIME_STORE: "sourceRuntimeStore",
} as const;

/** Query keys accepted by the hosted workspace tree endpoint. */
export const WORKSPACE_TREE_QUERY_KEYS = {
  PATH: "path",
} as const;

/** Line-ending names used by text-file transport and persistence. */
export const LINE_ENDINGS = {
  LF: "lf",
  CRLF: "crlf",
} as const;

/** Node network-interface address families used by hosted-server discovery. */
export const NETWORK_INTERFACE_FAMILIES = {
  IPV4: "IPv4",
} as const;

/** Hosted-server bind-address values and address literals used for resolution. */
export const SERVER_BIND_ADDRESSES = {
  LOCALHOST: "127.0.0.1",
  ALL_INTERFACES: "0.0.0.0",
  ALL_IPV6_INTERFACES: "::",
  IPV6_LOOPBACK: "::1",
  LOCALHOST_NAME: "localhost",
  IPV4_LOOPBACK_PREFIX: "127.",
} as const;

export type ServerBindAddress =
  (typeof SERVER_BIND_ADDRESSES)[keyof typeof SERVER_BIND_ADDRESSES];

/** Promise settlement states used when inspecting concurrent operations. */
export const PROMISE_SETTLED_STATUSES = {
  FULFILLED: "fulfilled",
  REJECTED: "rejected",
} as const;

/** Append-only coordination board entry discriminants. */
export const COORDINATION_ENTRY_KINDS = {
  NOTE: "note",
  CLAIM: "claim",
  RELEASE: "release",
  JOIN: "join",
  LEAVE: "leave",
} as const;

/** Delivery paths that determine coordination participant liveness. */
export const COORDINATION_PARTICIPANT_VIA = {
  MCP: "mcp",
  CLI: "cli",
} as const;

/** Internal glob tokens used when checking coordination claim intersections. */
export const COORDINATION_GLOB_TOKENS = {
  STAR: "star",
  ANY: "any",
  LITERAL: "literal",
  CLASS: "class",
  GLOBSTAR_SEGMENT: "**",
} as const;

/** Participant kinds represented on an execution-root coordination board. */
export const COORDINATION_PARTICIPANT_KINDS = {
  CTRL_YOKE_STEP: "ctrlyoke-step",
  EXTERNAL: "external",
} as const;

/** Language IDs for workspace files identified by their full filename. */
export const WORKSPACE_FILE_LANGUAGE_IDS = {
  DOCKERFILE: "dockerfile",
} as const;

/** Canonical language IDs supported by the workspace CodeMirror editor. */
export const CODEMIRROR_LANGUAGE_IDS = {
  JAVASCRIPT: "javascript",
  JSX: "jsx",
  TYPESCRIPT: "typescript",
  TSX: "tsx",
  PYTHON: "python",
  RUST: "rust",
  JSON: "json",
  MARKUP: "markup",
  CSS: "css",
  SCSS: "scss",
  YAML: "yaml",
  MARKDOWN: "markdown",
  JAVA: "java",
  CPP: "cpp",
  C: "c",
  PHP: "php",
} as const;

export type CodeMirrorLanguageId =
  (typeof CODEMIRROR_LANGUAGE_IDS)[keyof typeof CODEMIRROR_LANGUAGE_IDS];

/** VS Code URI schemes used by extension-host integrations. */
export const VSCODE_URI_SCHEMES = {
  FILE: "file",
  OUTPUT: "output",
  /** vscode.git file contents at a ref; the query is JSON `{ path, ref }`. */
  GIT: "git",
  /** A commit's multi-file diff, opened from the Timeline or the SCM Graph. */
  SCM_HISTORY_ITEM: "scm-history-item",
} as const;

/** Name of the manifest that identifies a ctrlyoke-managed bundle assets directory. */
export const BUNDLE_MANIFEST_FILE_NAME = ".ctrlyoke-assets.json";

/** Supported locations for persisted workflow run history. */
export const RUN_HISTORY_LOCATIONS = {
  USER: "user",
  WORKSPACE: "workspace",
} as const;

/** String representations used when booleans cross a text-based boundary. */
export const BOOLEAN_STRING_VALUES = {
  TRUE: "true",
  FALSE: "false",
} as const;

/** Workspace-local paths shared by the extension and standalone MCP server. */
export const CTRLYOKE_DIR = ".ctrlyoke";
/** Red Hat's YAML extension owns YAML schema validation when installed. */
export const VSCODE_YAML_EXTENSION_ID = "redhat.vscode-yaml";
export const LOGS_DIR = "logs";
export const CAPABILITIES_FILE = "capabilities.json";

/** Limit value shared by workflow and settings schemas to mean no bound. */
export const UNLIMITED_LIMIT = -1;

/** Option values used by the shared limit picker; these are UI sentinels. */
export const LIMIT_SELECTION_VALUES = {
  UNLIMITED: "unlimited",
  NEVER: "never",
  CUSTOM: "custom",
} as const;

/** Default workflow step limit shared by settings and the standalone MCP server. */
export const DEFAULT_MAX_STEPS = 100;

/** The quota guard's pause threshold when it is first turned on (the schema `default`). */
export const DEFAULT_USAGE_GUARD_PAUSE_PERCENT = 90;

/** Feature keys unlocked by a Pro entitlement. Keep gate sites on these constants. */
export const PRO_FEATURES = {
  HOSTED_DASHBOARD: "hosted-dashboard",
  REMOTE_ACCESS: "remote-access",
  HTTPS_CERTIFICATES: "https-certificates",
  MOBILE_PUSH: "mobile-push",
  AIR_GAPPED_ACTIVATION: "air-gapped-activation",
  CUSTOM_ICON_COLOR: "custom-icon-color",
} as const;

export type ProFeature = (typeof PRO_FEATURES)[keyof typeof PRO_FEATURES];

/** Public documentation site URLs (`docs/`, deployed at ctrlyoke.dev/docs). */
export const DOCS_URLS = {
  ROOT: "https://ctrlyoke.dev/docs",
  CLI_REFERENCE: "https://ctrlyoke.dev/docs/cli/ctrlyoke",
  BUILT_IN_CHECKS:
    "https://ctrlyoke.dev/docs/workflows/end-conditions#built-in-checks",
  COMMUNITY_TEMPLATES:
    "https://ctrlyoke.dev/docs/workflows/templates#community-templates",
} as const;

/** Public changelog for the release shown by the update check. */
export const UPDATE_CHANGELOG_URL =
  "https://github.com/FuzzyNova/ctrlyoke/blob/main/CHANGELOG.md";

/**
 * Third-party services whose data the dashboard shows. The UI names the
 * source wherever that data appears, so users know who provides it.
 */
export const DATA_SOURCES = {
  /** Searched live by the MCP Manager's registry tab. */
  MCP_REGISTRY: {
    label: "MCP Registry",
    host: "registry.modelcontextprotocol.io",
    url: "https://registry.modelcontextprotocol.io",
  },
  /** Model prices, bundled at build time by `scripts/sync-model-pricing.mjs`. */
  MODELS_DEV: {
    label: "models.dev",
    host: "models.dev",
    url: "https://models.dev",
  },
  /**
   * Searched live by the Agent & Skills Manager's skills tab. Its search and
   * download routes are undocumented, so every label names it explicitly.
   */
  SKILLS_SH: {
    label: "skills.sh",
    host: "skills.sh",
    url: "https://skills.sh",
    operator: "Vercel",
  },
} as const;

/**
 * The community template library: a public, PR-reviewed GitHub repository
 * (MIT-0) whose generated `index.json` the Templates tab's Discover page lists.
 * Files are read through jsDelivr's GitHub mirror, which needs no auth and has
 * no per-IP API rate limit; GitHub itself is only linked to, never fetched.
 */
export const COMMUNITY_TEMPLATES = {
  label: "ctrlyoke-templates",
  repo: "FuzzyNova/ctrlyoke-templates",
  branch: "main",
  /** Host every index and template download goes to. */
  cdnHost: "cdn.jsdelivr.net",
  /** Repository folder holding one `<template-name>.ctrlyoke.yaml` per template. */
  templatesDir: "templates",
  indexFile: "index.json",
  /** Major `schemaVersion` of `index.json` this ctrlyoke reads. */
  indexSchemaVersion: 1,
} as const;

/** Largest template file ctrlyoke downloads or installs from someone else. */
export const MAX_INSTALLED_TEMPLATE_BYTES = 256 * 1024;

/** Base URL the community library is downloaded from. */
export const COMMUNITY_TEMPLATES_CDN_BASE_URL = `https://${COMMUNITY_TEMPLATES.cdnHost}/gh/${COMMUNITY_TEMPLATES.repo}@${COMMUNITY_TEMPLATES.branch}`;

/** Links into the community template repository on GitHub. */
export const COMMUNITY_TEMPLATES_URLS = {
  REPO: `https://github.com/${COMMUNITY_TEMPLATES.repo}`,
  CONTRIBUTING: `https://github.com/${COMMUNITY_TEMPLATES.repo}/blob/${COMMUNITY_TEMPLATES.branch}/CONTRIBUTING.md`,
  REPORT_ISSUE: `https://github.com/${COMMUNITY_TEMPLATES.repo}/issues/new?template=report-template.yml`,
} as const;

/** The GitHub page showing one community template's source. */
export function getCommunityTemplateSourceUrl(file: string): string {
  return `${COMMUNITY_TEMPLATES_URLS.REPO}/blob/${COMMUNITY_TEMPLATES.branch}/${COMMUNITY_TEMPLATES.templatesDir}/${encodeURIComponent(file)}`;
}

/**
 * The file name a community install writes (and records as
 * `_templateMeta.communityInstallFile`): JSON entries stay `.ctrlyoke.json`,
 * every YAML entry (`.yaml` or `.yml`) is written as `.ctrlyoke.yaml`.
 */
export function getCommunityInstallFileName(id: string, file: string): string {
  const format = file.endsWith(`.ctrlyoke.${WORKFLOW_FILE_FORMATS.JSON}`)
    ? WORKFLOW_FILE_FORMATS.JSON
    : WORKFLOW_FILE_FORMATS.YAML;
  return `${id}.ctrlyoke.${format}`;
}

/**
 * The library's "Report a template" issue form, titled with the template's id.
 * The title is prefilled rather than the form's `template` field, because
 * GitHub reads a `template` query parameter as the form's file name.
 */
export function getCommunityTemplateReportUrl(id: string): string {
  return `${COMMUNITY_TEMPLATES_URLS.REPORT_ISSUE}&title=${encodeURIComponent(`Report: ${id}`)}`;
}

/** Verdicts a skills.sh security audit provider can return. */
export const SKILL_AUDIT_STATUSES = {
  PASS: "pass",
  WARN: "warn",
  FAIL: "fail",
} as const;

export type SkillAuditStatus =
  (typeof SKILL_AUDIT_STATUSES)[keyof typeof SKILL_AUDIT_STATUSES];

/** How many skills one skills.sh audits request may name. */
export const SKILLS_REGISTRY_MAX_AUDIT_BATCH = 25;

/** The skills.sh page for one skill. */
export function getSkillsShSkillUrl(source: string, slug: string): string {
  return `${DATA_SOURCES.SKILLS_SH.url}/${source}/${encodeURIComponent(slug)}`;
}

/** The skills.sh page for one provider's audit of a skill. */
export function getSkillsShAuditUrl(
  source: string,
  slug: string,
  providerSlug: string
): string {
  return `${getSkillsShSkillUrl(source, slug)}/security/${encodeURIComponent(providerSlug)}`;
}

/** The GitHub page for one file of `<owner>/<repo>` at a pinned commit. */
export function getGitHubBlobUrl(
  source: string,
  commitSha: string,
  repoPath: string
): string {
  const encodedPath = repoPath.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${source}/blob/${commitSha}/${encodedPath}`;
}

/** The GitHub page comparing two commits of `<owner>/<repo>`. */
export function getGitHubCompareUrl(
  source: string,
  fromSha: string,
  toSha: string
): string {
  return `https://github.com/${source}/compare/${fromSha}...${toSha}`;
}

/** Outcomes of checking an installed registry skill against its repository. */
export const SKILL_UPDATE_STATUSES = {
  UP_TO_DATE: "upToDate",
  UPDATE_AVAILABLE: "updateAvailable",
  /** The skill is no longer in its repository. */
  NOT_FOUND: "notFound",
  /** The check itself failed; the result carries the error. */
  FAILED: "failed",
} as const;

export type SkillUpdateStatus =
  (typeof SKILL_UPDATE_STATUSES)[keyof typeof SKILL_UPDATE_STATUSES];

const LICENSE_PRICING_URL = "https://ctrlyoke.dev/pricing/";

/** User-facing licensing command actions and destinations. */
export const LICENSE_UI = {
  OPEN_PRICING: "Open pricing",
  PRICING_URL: LICENSE_PRICING_URL,
  SUPPORT_EMAIL: "support@ctrlyoke.dev",
  REMOTE_ACCESS_UPSELL:
    "Remote access is a Pro feature. Your localhost dashboard remains free; start a 14-day trial or view Pro pricing.",
  REMOTE_ACCESS_TRIAL_AVAILABLE:
    "Your 14-day remote-access trial starts the first time you enable it.",
  CUSTOM_ICON_UPSELL:
    "Custom icon colors are a Pro thank-you perk. View Pro pricing to unlock them.",
  /** `ctrlyoke server` startup line when the trial has not started yet. */
  SERVER_REMOTE_TRIAL_AVAILABLE:
    "Remote access: your 14-day trial starts when another device first opens this dashboard.",
  /**
   * `ctrlyoke server` line when remote access is not available over HTTPS.
   * It names every free way to activate, because a headless machine has no
   * local browser.
   */
  SERVER_REMOTE_ACCESS_BLOCKED: `Remote access needs Pro. Other devices that open this URL can only activate a license there; this machine's own browser gets the full dashboard. You can also run "ctrlyoke license activate" in this shell, or set CTRLYOKE_LICENSE_KEY_FILE before starting the server. Pricing: ${LICENSE_PRICING_URL}`,
  /**
   * The same line over plain HTTP, where the activation page refuses license
   * keys and files so they never cross the network unencrypted.
   */
  SERVER_REMOTE_ACCESS_BLOCKED_HTTP: `Remote access needs Pro. Other devices that open this URL see only a license activation page, which accepts a license only over HTTPS (restart with --https); this machine's own browser gets the full dashboard. To activate from this shell, run "ctrlyoke license activate", or set CTRLYOKE_LICENSE_KEY_FILE before starting the server. Pricing: ${LICENSE_PRICING_URL}`,
  /** Settings note for a network bind without remote-access entitlement. */
  REMOTE_CLIENTS_GATED:
    "Without Pro or an active trial, other devices that open the dashboard see only a license activation page.",
  /** Activation page: why this device sees it instead of the dashboard. */
  LICENSE_GATE_INTRO:
    "Opening the ctrlyoke dashboard from another device needs ctrlyoke Pro, and the free remote-access trial for this ctrlyoke installation has ended.",
  /** Activation page over plain HTTP, where it accepts no license. */
  LICENSE_GATE_INSECURE:
    'This connection is not encrypted, so this page doesn\'t accept a license key or license file. Run "ctrlyoke license activate" in a terminal on the machine running ctrlyoke, or restart the server with --https and reload this page.',
  /** Activation page: the routes that need no license. */
  LICENSE_GATE_FREE_ROUTES:
    'You can also run "ctrlyoke license activate" in a terminal on that machine, or use the dashboard in a browser on that machine, which is free.',
  LICENSE_GATE_RATE_LIMITED:
    "Too many license requests from this page. Wait a minute, then try again.",
  LICENSE_GATE_HTTPS_REQUIRED:
    "This page accepts a license key or license file only over HTTPS.",
  LICENSE_GATE_UNSUPPORTED: "The license activation page can't do that.",
} as const;

/**
 * What the hosted server gives a client with a valid token. A remote client
 * without Pro or an active trial gets only the license activation page
 * (LICENSE 2.5 §§1, 2(e)), never anything from the workspace.
 */
export const HOSTED_CLIENT_ACCESS = {
  FULL: "full",
  LICENSE_GATE: "license-gate",
} as const;

/** What a browser does after the server it is connected to restarts. */
export const SERVER_RESTART_OUTCOMES = {
  /** Its address still works: wait for the reconnect. */
  RECONNECT: "reconnect",
  /** The port or scheme changed: offer the new address. */
  MOVED: "moved",
  /** The server now listens only on its own machine. */
  LOCKED_OUT: "lockedOut",
  /** The token was regenerated: the new link is on the machine. */
  NEW_TOKEN: "newToken",
} as const;

export type ServerRestartOutcomeKind =
  (typeof SERVER_RESTART_OUTCOMES)[keyof typeof SERVER_RESTART_OUTCOMES];

export type HostedClientAccess =
  (typeof HOSTED_CLIENT_ACCESS)[keyof typeof HOSTED_CLIENT_ACCESS];

/** The license activation page's own socket and limits. */
export const HOSTED_LICENSE_GATE = {
  SOCKET_PATH: "/ws/license",
  /**
   * Page global the server injects in place of the standalone shim. Its value
   * is a `LicenseGateBootstrap`.
   */
  BOOTSTRAP_GLOBAL: "__ctrlyokeLicenseGate",
  /** License requests one gate socket may make per window. */
  MAX_REQUESTS_PER_WINDOW: 5,
  RATE_WINDOW_MS: 60_000,
  MAX_PAYLOAD_BYTES: 256 * 1024,
  RECONNECT_DELAY_MS: 3_000,
} as const;

/** What `ctrlyoke server` reports about remote access at startup. */
export const REMOTE_ACCESS_STATUSES = {
  /** The server was asked to listen only on this machine. */
  NOT_REQUESTED: "not-requested",
  PRO: "pro",
  TRIAL_AVAILABLE: "trial-available",
  TRIAL_ACTIVE: "trial-active",
  BLOCKED: "blocked",
} as const;

export type RemoteAccessStatusKind =
  (typeof REMOTE_ACCESS_STATUSES)[keyof typeof REMOTE_ACCESS_STATUSES];

/** How this copy of ctrlyoke was installed. */
export const CLI_DISTRIBUTIONS = {
  NPM: "npm",
  VSCODE_EXTENSION: "vscode-extension",
} as const;

export type CliDistribution =
  (typeof CLI_DISTRIBUTIONS)[keyof typeof CLI_DISTRIBUTIONS];

export const CLI_DISTRIBUTION_LABELS: Record<CliDistribution, string> = {
  [CLI_DISTRIBUTIONS.NPM]: "npm package",
  [CLI_DISTRIBUTIONS.VSCODE_EXTENSION]: "bundled with the VS Code extension",
};

export const INSTALLATION_KIND_LABELS = {
  cli: "CLI",
  "vscode-extension": "VS Code extension",
} as const;

// ============================================================================
// MESSAGE TYPES - Communication between extension and webview
// ============================================================================
export const SEARCH_HISTORY_ERROR_CODES = {
  INVALID_PATTERN: "invalidPattern",
  REGEX_TIMEOUT: "regexTimeout",
} as const;

export const MESSAGE_TYPES = {
  WORKSPACE_FILE_CHANGED: "WORKSPACE_FILE_CHANGED",
  // Extension -> Webview
  // Ordered envelope of ordinary extension → webview messages, sent so a burst
  // (e.g. a live output replay) costs the dashboard one render instead of one
  // per message. Internal transport only; members are dispatched in order.
  MESSAGE_BATCH: "messageBatch",
  INIT: "init",
  FILE_SELECTED: "fileSelected",
  SESSION_RESTORED: "sessionRestored", // Restore previous session with runtime state preserved
  EXECUTION_STARTED: "executionStarted",
  EXECUTION_STATE_CHANGED: "executionStateChanged",
  ACTIVE_STEP_INDICES_CHANGED: "activeStepIndicesChanged",
  PROGRESS_UPDATE: "progressUpdate",
  STEP_STATUS_CHANGED: "stepStatusChanged",
  RETRY_ATTEMPT_CHANGED: "retryAttemptChanged",
  CLI_OUTPUT: "cliOutput",
  SUB_WORKFLOW_SETTLED: "subWorkflowSettled",
  CLI_STREAMING_CHUNK: "cliStreamingChunk",
  CLI_STREAMING_EVENTS: "cliStreamingEvents", // Structured events for Claude/Codex CLI
  CONTEXT_WINDOW_UPDATE: "contextWindowUpdate", // Live context window usage update (extension -> webview)
  FINAL_STEP_CONTEXT_WINDOW_UPDATE: "finalStepContextWindowUpdate", // Live final-step context-window usage update
  STATUS_MESSAGE: "statusMessage",
  EXECUTION_COMPLETED: "executionCompleted",
  STEPS_EXTENDED: "stepsExtended", // Send updated steps list after queue extension
  PROMPT_DELETED: "promptDeleted", // Notify webview that a prompt was deleted
  UPDATE_FINAL_PROMPT: "updateFinalStep", // Bidirectional: webview updates workflow-level finalStep; extension pushes latest finalStep
  FINAL_PROMPT_STATUS_CHANGED: "finalStepStatusChanged", // Granular runtime status updates for finalStep phase
  FINAL_PROMPT_OUTPUT: "finalStepOutput", // CLI output for finalStep keyed by loop index
  FINAL_PROMPT_STREAMING_CHUNK: "finalStepStreamingChunk", // Incremental streaming text chunk for finalStep
  FINAL_PROMPT_STREAMING_EVENTS: "finalStepStreamingEvents", // Structured streaming events for finalStep
  COORDINATION_SCOPE_UPDATED: "coordinationScopeUpdated",
  STEP_LIMIT_REACHED: "stepLimitReached",
  EXECUTION_TIME_LIMIT_REACHED: "executionTimeLimitReached",
  END_CONDITION_SCRIPT_CREATED: "endConditionScriptCreated",
  END_CONDITION_SCRIPT_CREATION_FAILED: "endConditionScriptCreationFailed",

  // Webview -> Extension (Logging)
  LOG_MESSAGE: "logMessage", // Forward webview log entries to extension Log class (payload: { level: LogLevel, message: string })
  // VS Code panel only: the dashboard bundle never mounted, so ask the extension
  // to reassign webview.html (a page-side location.reload() blanks the webview).
  PANEL_RELOAD_REQUEST: "panelReloadRequest",

  // Webview -> Extension
  READY: "ready",
  SELECT_FILE: "selectFile",
  APPEND_FILE: "appendFile",
  APPEND_INLINE_SUB_WORKFLOW: "appendInlineSubWorkflow", // Webview -> Extension: { definition, position, mutation?, inlineCopy? } queue one sub-workflow step whose `workflow` is that inline definition (an existing workflow copied in); answered only by feedback on a refusal
  EDIT_FILE: "editFile",
  CLEAR_WORKFLOW: "clearWorkflow", // Clear current workflow, start blank
  ENABLE_SERVER: "enableServer",
  DISABLE_SERVER: "disableServer", // Refused from a browser client: it would cut that client off
  RESTART_SERVER: "restartServer", // Webview -> host: restart the hosted server so changed settings apply
  RUN: "run",
  PAUSE: "pause",
  RESUME: "resume",
  STOP: "stop",
  SHOW_OUTPUT: "showOutput",
  EXPORT_OUTPUT: "exportOutput",
  CHANGE_HARNESS: "changeHarness",
  RETRY_HARNESS_DETECTION: "retryHarnessDetection",

  // Prompt Editor - Webview -> Extension
  EXECUTE_PROMPT: "executePrompt", // Send/Add with properties
  EXECUTE_PROMPT_ERROR: "executePromptError", // Extension -> Webview: Notify failure so editor can restore content
  UPDATE_PROMPT: "updatePrompt", // Update existing prompt in queue
  UPDATE_STEP_COLOR: "updateStepColor", // Update only a step's authored identity color
  UPDATE_STEPS: "updateSteps", // Apply one partial property patch to multiple editable steps
  INSERT_WORKFLOW_STEP: "insertWorkflowStep", // Insert a fully-shaped workflow step after a selected index
  SET_WORKFLOW_STEP_PRESET: "setWorkflowStepPreset", // Set or delete one named entry in the workflow's own stepPresets map
  CANCEL_EDIT: "cancelEdit", // Exit edit mode
  SELECT_PROMPT_FOR_EDIT: "selectPromptForEdit", // Load prompt into editor
  DELETE_PROMPT: "deletePrompt", // Delete prompt from queue
  CREATE_END_CONDITION_SCRIPT: "createEndConditionScript",

  // Workflow Status - Webview <-> Extension
  UPDATE_WORKFLOW_NAME: "updateWorkflowName", // Webview -> Extension: Save new workflow name
  WORKFLOW_NAME_UPDATED: "workflowNameUpdated", // Extension -> Webview: Confirm name update
  STEP_COLOR_UPDATED: "stepColorUpdated", // Extension -> Webview: Confirm a step color update
  GET_RECENT_WORKFLOWS: "getRecentWorkflows", // Webview -> Extension: Request workflow history
  RECENT_WORKFLOWS: "recentWorkflows", // Extension -> Webview: Send workflow history
  RECENT_WORKFLOW_UPDATED: "recentWorkflowUpdated", // Extension -> Webview (broadcast): one lineage's dropdown row changed
  LOAD_WORKFLOW: "loadWorkflow", // Webview -> Extension: Load specific workflow
  CLEAR_WORKFLOW_HISTORY: "clearWorkflowHistory", // Webview -> Extension: Move every non-live lineage to Recently deleted; requires { confirmation: CLEAR_HISTORY_CONFIRMATION_PHRASE }
  HISTORY_CLEAR_PREVIEW_REQUEST: "historyClearPreviewRequest", // Webview -> Extension: { requestId } count what Clear all history would move
  HISTORY_CLEAR_PREVIEW: "historyClearPreview", // Extension -> Webview: request-correlated HistoryClearPreview
  HISTORY_TRASHED: "historyTrashed", // Extension -> Webview: a delete moved history into Recently deleted (drives the Undo toast)
  HISTORY_TRASH_LIST_REQUEST: "historyTrashListRequest", // Webview -> Extension: list Recently deleted entries
  HISTORY_TRASH_LIST: "historyTrashList", // Extension -> Webview: Recently deleted entries, newest first
  HISTORY_TRASH_RESTORE: "historyTrashRestore", // Webview -> Extension: { entryId } put a trashed entry back
  HISTORY_TRASH_PURGE: "historyTrashPurge", // Webview -> Extension: { entryId } permanently delete one trashed entry
  HISTORY_TRASH_EMPTY: "historyTrashEmpty", // Webview -> Extension: { confirmation } permanently delete every trashed entry
  HISTORY_TRASH_RESULT: "historyTrashResult", // Extension -> Webview: outcome of a restore/purge/empty action
  TOGGLE_WORKFLOW_FAVORITE: "toggleWorkflowFavorite", // Webview -> Extension: Toggle favorite on a recent workflow entry { filePath }
  SET_SCHEDULE: "setSchedule",
  CLEAR_SCHEDULE: "clearSchedule",

  // Settings view messages
  CHANGE_MODEL: "changeModel",
  CHANGE_AGENT: "changeAgent",
  CHANGE_MCP_SERVERS: "changeMcpServers",
  CHANGE_RESUME_SESSION: "changeResumeSession",
  OPEN_SETTINGS: "openSettings", // Open VS Code settings for ctrlyoke
  OPEN_GLOBAL_SETTINGS_TAB: "openGlobalSettingsTab", // Extension/webview navigation to a settings tab
  OPEN_VSCODE_MCP_BROWSER: "openVscodeMcpBrowser", // Webview -> Extension: Open VS Code's native MCP server browser
  EXECUTE_VSCODE_COMMAND: "executeVscodeCommand", // Webview -> Extension: execute a whitelisted native command
  MODEL_OPTIONS_UPDATE: "modelOptionsUpdate", // Refresh model lists after registry loads
  HARNESS_STATUS_UPDATE: "harnessStatusUpdate", // Update harness availability
  HARNESS_DETECTION_RETRY_RESULT: "harnessDetectionRetryResult", // Result of a client-scoped detection retry
  HARNESS_CAPABILITY_SNAPSHOT: "harnessCapabilitySnapshot", // Installed-version-aware harness facts
  AGENTS_UPDATE: "agentsUpdate", // Update available agents list
  SKILLS_UPDATE: "skillsUpdate", // Update available skills list
  GLOBAL_SETTINGS_UPDATED: "globalSettingsUpdated", // Extension -> Webview: Config changed, update settings only (no workflow reset)
  GLOBAL_SETTINGS_LOAD_REQUEST: "globalSettingsLoadRequest", // Webview -> Extension: Request full settings payload
  GLOBAL_SETTINGS_LOADED: "globalSettingsLoaded", // Extension -> Webview: Full settings payload + sources
  UPDATE_GLOBAL_SETTING: "updateGlobalSetting", // Webview -> Extension: { path, value, scope }
  GLOBAL_SETTING_UPDATED: "globalSettingUpdated", // Extension -> Webview: { path, value, source } acknowledgment
  RELOAD_WINDOW: "reloadWindow", // Webview -> Extension: Apply startup-frozen settings after a window reload
  REQUEST_HARNESS_USAGE: "requestHarnessUsage", // Webview -> Extension: return cache and refresh in background
  REFRESH_HARNESS_USAGE: "refreshHarnessUsage", // Webview -> Extension: refresh provider usage
  HARNESS_USAGE_UPDATED: "harnessUsageUpdated", // Extension -> Webview: normalized usage snapshots
  REQUEST_WORKSPACE_STATS: "requestWorkspaceStats", // Webview -> Extension: return cache and refresh in background
  REFRESH_WORKSPACE_STATS: "refreshWorkspaceStats", // Webview -> Extension: rebuild workspace statistics
  WORKSPACE_STATS_UPDATED: "workspaceStatsUpdated", // Extension -> Webview: workspace statistics snapshot
  COMMIT_MESSAGE_GENERATION_UPDATED: "commitMessageGenerationUpdated", // Extension -> Webview: Latest real git diff input used for commit generation
  GET_CONFIG: "getConfig", // Webview -> Extension: Request config value
  UPDATE_CONFIG: "updateConfig", // Webview -> Extension: Update config value
  CONFIG_VALUE: "configValue", // Extension -> Webview: Send config value
  BROWSE_AND_ADD_EXTERNAL_ROOT: "browseAndAddExternalRoot", // Webview -> Extension: { scope, workflowIdentity?, target? } OS folder picker, appends result to permissions.trustedExternalRoots for that scope, the workflow, or (target) defaults.trustedExternalRoots
  UPDATE_EXTERNAL_ROOT_DECISION: "updateExternalRootDecision", // Webview -> Extension: change a workspace-scope external-root trust decision
  SPELLING_ADD_WORD: "spellingAddWord", // Webview -> Extension: { word, scope } append one word to that scope's spelling.words if missing
  DISABLE_STATUS_LINE_TRACKING: "disableStatusLineTracking", // Webview -> Extension: disable one harness's global statusline tracking
  SET_STATUS_LINE_FORMAT_MODE: "setStatusLineFormatMode", // Webview -> Extension: set shared/per-harness statusline format mode

  // Secret registry - Webview <-> Extension
  REQUEST_SECRET_REGISTRY: "requestSecretRegistry",
  SECRET_REGISTRY_UPDATE: "secretRegistryUpdate",
  SET_SECRET: "setSecret",
  SECRET_SET: "secretSet",
  DELETE_SECRET: "deleteSecret",
  SECRET_DELETED: "secretDeleted",

  // Batch approval interaction port - Extension <-> Webview. First caller is
  // workspace secret-grant approval (see SecretGrantsTrustPrompt.ts); the
  // extension awaits BATCH_APPROVAL_RESPONSE before continuing.
  SHOW_BATCH_APPROVAL_REQUEST: "showBatchApprovalRequest",
  BATCH_APPROVAL_RESPONSE: "batchApprovalResponse",
  SHOW_CHOICE_REQUEST: "showChoiceRequest",
  CHOICE_RESPONSE: "choiceResponse",
  REQUEST_EXTERNAL_FILE_ACCESS: "requestExternalFileAccess", // Webview -> Extension: offer to open a refused external file
  EXTERNAL_FILE_ACCESS_RESULT: "externalFileAccessResult", // Extension -> Webview: { requestId, granted }
  WORKFLOW_EXTERNAL_ROOTS_APPROVAL_REQUIRED:
    "workflowExternalRootsApprovalRequired",

  // Workflow Properties - Settings Panel <-> Extension
  UPDATE_WORKFLOW_PROPERTY: "updateWorkflowProperty", // Webview -> Extension: Save workflow property (to working file or pending)
  UPDATE_WORKFLOW_PROPERTIES: "updateWorkflowProperties", // Webview -> Extension: Save multiple workflow properties atomically
  SET_AS_DEFAULT: "setAsDefault", // Webview -> Extension: Update VS Code global setting
  WORKFLOW_PROPERTIES_UPDATE: "workflowPropertiesUpdate", // Extension -> Webview: Send updated workflow properties
  WORKFLOW_LOADED: "workflowLoaded", // Extension -> Webview: Workflow loaded, enable UI
  WORKFLOW_UNLOADED: "workflowUnloaded", // Extension -> Webview: Workflow unloaded, disable UI

  // New Workflow Modal - Extension -> Webview
  OPEN_NEW_WORKFLOW_MODAL: "openNewWorkflowModal",
  TEMPLATE_CATALOG_REQUEST: "templateCatalogRequest",
  TEMPLATE_CATALOG_LOADED: "templateCatalogLoaded",
  TEMPLATE_INFO: "templateInfo",
  DEFAULT_TEMPLATE_SET: "defaultTemplateSet",
  TEMPLATE_VARIABLE_DEFAULTS_SET: "templateVariableDefaultsSet",
  WORKFLOW_CREATED: "workflowCreated",
  CLOSE_MODAL: "closeModal",

  // New Workflow Modal - Webview -> Extension
  NEW_WORKFLOW: "newWorkflow", // Opens modal (from button click)
  TEMPLATE_SELECTED: "templateSelected",
  SET_DEFAULT_TEMPLATE: "setDefaultTemplate",
  SET_TEMPLATE_VARIABLE_DEFAULTS: "setTemplateVariableDefaults",
  CREATE_WORKFLOW: "createWorkflow",
  CREATE_CUSTOM_TEMPLATE: "createCustomTemplate", // { name, scope, format, baseTemplateId } — fully webview-driven, no native VS Code UI
  BROWSE_TEMPLATE_FILE: "browseTemplateFile", // Request OS file picker for a template variable

  // New Workflow Modal - Extension -> Webview
  TEMPLATE_FILE_SELECTED: "templateFileSelected", // OS file picker result for a template variable
  CUSTOM_TEMPLATE_CREATED: "customTemplateCreated", // { templates, templateId } on success, or { error }

  // CodeMirror editor - Webview <-> Extension
  REQUEST_COMPLETIONS: "requestCompletions", // Request autocomplete suggestions
  COMPLETIONS_RESPONSE: "completionsResponse", // Return autocomplete suggestions
  SCRIPT_COMPLETIONS_REQUEST: "scriptCompletionsRequest",
  SCRIPT_COMPLETIONS_RESPONSE: "scriptCompletionsResponse",
  HARNESS_FLAG_COMPLETIONS_REQUEST: "harnessFlagCompletionsRequest",
  HARNESS_FLAG_COMPLETIONS_RESPONSE: "harnessFlagCompletionsResponse",
  PERMISSION_COMPLETIONS_REQUEST: "permissionCompletionsRequest",
  PERMISSION_COMPLETIONS_RESPONSE: "permissionCompletionsResponse",
  BRANCH_LIST_REQUEST: "branchListRequest",
  BRANCH_LIST_RESPONSE: "branchListResponse",
  WORKTREE_DIRECTORY_LIST_REQUEST: "worktreeDirectoryListRequest",
  WORKTREE_DIRECTORY_LIST_RESPONSE: "worktreeDirectoryListResponse",
  OPEN_FILE: "openFile", // Open file from an @file / #selection: / #sym: link
  OPEN_SETTINGS_FILE: "openSettingsFile", // Webview -> Extension: open the user/workspace settings.json for a given scope
  OPEN_WEB_LINK: "openWebLink", // Webview -> Extension: open a web or email address outside the panel
  OPEN_SKILL: "openSkill", // Open a resolved ctrlyoke SKILL.md link
  OPEN_PROMPT_FILE: "openPromptFile", // Open a lone prompt-file reference
  OPEN_GIT_CHANGE: "openGitChange", // Webview -> Extension: open a git diff in a new editor (legacy)
  OPEN_WORKTREE: "openWorktree", // Webview -> Extension: open a recorded worktree in a new window
  VIEW_WORKTREE_DIFF: "viewWorktreeDiff", // Webview -> Extension: view a recorded worktree branch against its base
  MERGE_WORKTREE: "mergeWorktree", // Webview -> Extension: merge a managed run's branch into its source checkout
  WORKTREE_MERGE_RESULT: "worktreeMergeResult", // Extension -> Webview: persisted merge projection
  REQUEST_WORKTREE_MANAGEMENT_STATE: "requestWorktreeManagementState",
  WORKTREE_MANAGEMENT_STATE: "worktreeManagementState",
  WORKTREE_MANAGEMENT_ACTION: "worktreeManagementAction",
  SYNC_NAMED_WORKTREE: "syncNamedWorktree", // Webview -> Extension: two-way merge a named worktree's branch with the source checkout's current branch
  UPDATE_NAMED_WORKTREE_FROM_SOURCE: "updateNamedWorktreeFromSource", // Webview -> Extension: merge the source branch into a named worktree
  WORKTREE_MANAGEMENT_ACTION_RESULT: "worktreeManagementActionResult", // Extension -> Webview: round-trip result for a worktree management action/sync, correlated by the requestId the webview sent
  EXIT_IDLE_TERMINALS: "exitIdleTerminals", // Webview -> Extension: exit the harness terminals idle workflows kept open (one lineage or all), releasing any named worktree they held
  DASHBOARD_HOST_ACTION_RESULT: "dashboardHostActionResult", // Extension -> Webview: scoped native-host action outcome
  OPEN_WORKTREE_OWNER: "openWorktreeOwner",
  OPEN_PRIOR_CONTEXT: "openPriorContext", // Webview -> Extension: preview inline $prior-context expansion (legacy)
  // REQUEST_GIT_CHANGE_PREVIEW and GIT_CHANGE_PREVIEW_RESULT removed — browser now opens
  // the WorkspaceDiffPane via openToGitRef(); VS Code uses OPEN_GIT_CHANGE → native commands.
  REQUEST_PRIOR_CONTEXT_PREVIEW: "requestPriorContextPreview", // Webview -> Extension: request prior-context XML for preview modal
  PRIOR_CONTEXT_PREVIEW_RESULT: "priorContextPreviewResult", // Extension -> Webview: { ref, content } XML for modal
  EXPORT_CONTENT_PREVIEW: "exportContentPreview", // Webview -> Extension: open preview content in VS Code editor
  VALIDATE_FILE_REF: "validateFileRef", // Webview -> Extension: { seq, filePath, address }
  FILE_REF_VALIDATION: "fileRefValidation", // Extension -> Webview: addressed file-ref result
  VALIDATE_CONTEXT_REFS: "validateContextRefs", // Webview -> Extension: Validate inline @/#/~ context references
  CONTEXT_REFS_VALIDATION: "contextRefsValidation", // Extension -> Webview: Inline context reference validation results
  VALIDATE_WORKFLOW_DOCUMENT: "validateWorkflowDocument", // Webview -> Extension: Validate unsaved ctrlyoke workflow text
  WORKFLOW_DOCUMENT_DIAGNOSTICS: "workflowDocumentDiagnostics", // Extension -> Webview: Path-based workflow schema issues
  INSERT_PROMPT_REFERENCES: "insertPromptReferences", // Extension -> Webview: insert raw context references into the live prompt editor

  // Image paste - Webview <-> Extension
  CONVERT_PROMPT_TO_FILE: "convertPromptToFile", // Webview -> Extension: write prompt text to a prompt file
  PROMPT_FILE_CREATED: "promptFileCreated", // Extension -> Webview: { seq, reference, resolvedPath } or { seq, error }
  SAVE_PASTED_IMAGE: "savePastedImage", // Webview -> Extension: save a pasted clipboard image to disk
  PASTED_IMAGE_SAVED: "pastedImageSaved", // Extension -> Webview: { seq, relativePath } or { seq, error }
  SAVE_DROPPED_FILE: "saveDroppedFile", // Webview -> Extension: { seq, name, dataBase64 }
  DROPPED_FILE_SAVED: "droppedFileSaved", // Extension -> Webview: { seq, relativePath } or { seq, error }
  RESOLVE_DROPPED_URI: "resolveDroppedUri", // Webview -> Extension: { seq, uri }
  DROPPED_URI_RESOLVED: "droppedUriResolved", // Extension -> Webview: { seq, relativePath, isDirectory } or { seq, error }
  SAVE_OUTPUT_SNAPSHOT: "saveOutputSnapshot", // Webview -> Extension: save a pending output capture to disk
  OUTPUT_SNAPSHOT_SAVED: "outputSnapshotSaved", // Extension -> Webview: { seq, relativePath } or { seq, error }
  REQUEST_FILE_PREVIEW_URI: "requestFilePreviewUri", // Webview -> Extension: resolve a workspace file path to a displayable webview URI
  FILE_PREVIEW_URI_RESPONSE: "filePreviewUriResponse", // Extension -> Webview: { seq, uri } or { seq, error }

  // Token counting - Webview -> Extension: Request token counts for attachment references
  REQUEST_ATTACHMENT_TOKEN_COUNTS: "requestAttachmentTokenCounts",
  // Extension -> Webview: Return token counts for requested references
  ATTACHMENT_TOKEN_COUNTS_RESPONSE: "attachmentTokenCountsResponse",

  // Output history messages
  OUTPUT_HISTORY_LOADED: "outputHistoryLoaded", // Extension -> Webview: Load history for display
  LOAD_RUN_VIEW: "loadRunView", // Webview -> Extension: Switch this client's displayed draft/run
  FIND_IN_RUN_VIEW: "findInRunView",
  FIND_IN_RUN_VIEW_RESULT: "findInRunViewResult",
  LOAD_RUN_VIEW_PAGES: "loadRunViewPages", // Webview -> Extension: Fetch bodies of a paged run view by page id
  RUN_VIEW_PAGES_LOADED: "runViewPagesLoaded", // Extension -> Webview: Page bodies for a LOAD_RUN_VIEW_PAGES request
  LOAD_CHILD_RUN_CHANGES: "loadChildRunChanges", // Webview -> Extension: Fetch one child attempt's redacted history for its changes dialog
  ADD_OUTPUT_BOOKMARK: "addOutputBookmark", // Webview -> Extension: Bookmark one output event of a run
  UPDATE_OUTPUT_BOOKMARK: "updateOutputBookmark", // Webview -> Extension: Rename or recolor a run's output bookmark
  REMOVE_OUTPUT_BOOKMARK: "removeOutputBookmark", // Webview -> Extension: Remove a run's output bookmark
  OUTPUT_BOOKMARKS_UPDATED: "outputBookmarksUpdated", // Extension -> Webview: A run's full output bookmark list
  CHILD_RUN_CHANGES: "childRunChanges", // Extension -> Webview: A child attempt's redacted history, request-correlated
  LIST_STEP_CHILD_RUNS: "listStepChildRuns", // Webview -> Extension: List one workflow step's child runs (this run, and other runs at level 1)
  STEP_CHILD_RUNS: "stepChildRuns", // Extension -> Webview: A workflow step's child runs, request-correlated
  DELETE_CHILD_RUN: "deleteChildRun", // Webview -> Extension: Permanently delete one child attempt's directory
  CHILD_RUN_DELETED: "childRunDeleted", // Extension -> Webview: A child attempt was deleted, request-correlated
  LOAD_RUN_SUMMARIES: "loadRunSummaries", // Webview -> Extension: Fetch another lineage's run list (summary-only, no view switch)
  RUN_SUMMARIES_LOADED: "runSummariesLoaded", // Extension -> Webview: Manifest-only run listing for one lineage, request-correlated
  SEARCH_HISTORY: "searchHistory", // Webview -> Extension: Search global run history
  SEARCH_HISTORY_RESULTS: "searchHistoryResults", // Extension -> Webview: Return global history matches
  SEARCH_HISTORY_PARTIAL_RESULTS: "searchHistoryPartialResults", // Extension -> Webview: Interim matches pushed while a scan is still in progress; superseded by the final SEARCH_HISTORY_RESULTS
  SEARCH_HISTORY_ERROR: "searchHistoryError", // Extension -> Webview: Search request failed with a user-correctable query error
  SEARCH_INDEX_REBUILD_PROGRESS: "searchIndexRebuildProgress", // Extension -> Webview: Progress push while a search had to block on a full index rebuild
  OPEN_HISTORY_SEARCH: "openHistorySearch", // Extension -> Webview: Open global history search UI
  DELETE_RUN_HISTORY: "deleteRunHistory", // Webview -> Extension: Delete a single run by address, any run in the lineage (not required to be the viewed run)
  DELETE_ALL_RUNS_FOR_LINEAGE: "deleteAllRunsForLineage", // Webview -> Extension: Delete every non-executing run of an explicit lineage (run-navigation panel's "Delete all runs")
  CHILD_RUN_ROWS_UPDATED: "childRunRowsUpdated", // Extension -> Webview: refreshed child attempt rows
  SHOWN_RUN_SUMMARY_UPDATED: "shownRunSummaryUpdated", // Extension -> Webview: fresh summary and/or warnings of the shown run (top-level or inline child), pushed when it settles, pauses, or its warnings change
  RUN_VIEW_LOADED: "runViewLoaded", // Extension -> Webview: Atomic definition/settings/output snapshot for a view address
  REQUEST_WORKSPACE_SNAPSHOT_CONTENT: "requestWorkspaceSnapshotContent", // Webview -> Extension: Fetch one changed file's captured snapshot content
  WORKSPACE_SNAPSHOT_CONTENT: "workspaceSnapshotContent", // Extension -> Webview: Request-correlated snapshot content
  WORKFLOW_VIEW_IDENTITY: "workflowViewIdentity", // Extension -> Webview: Authoritative address + revisions after a definition write
  WORKFLOW_ACTION_FAILED: "workflowActionFailed", // Extension -> Webview: { action, error, requestId? } an addressed view/mutation/run action was rejected
  EDIT_INLINE_IN_NEW_RUN: "editInlineInNewRun", // Webview -> Extension: { address: InlineViewAddress } reopen this inline path editable in an unstarted run (reused when it holds the same definition, else seeded from the viewed run)
  OPEN_INLINE_ADDRESS: "openInlineAddress", // Webview -> Extension: { address?: InlineViewAddress; child?: ChildRunAddress } close this client's stack and restore the chain an INLINE address (or a child run) names
  OPEN_INLINE_PROJECTION: "openInlineProjection", // Webview -> Extension: { from, segment } push one inline-projection frame over this client's current address
  CLOSE_INLINE_PROJECTION: "closeInlineProjection", // Webview -> Extension: { toDepth } pop this client's inline-projection frames (Back, breadcrumb jump)
  INLINE_PROJECTION_ACTION_REFUSED: "inlineProjectionActionRefused", // Extension -> Webview: action blocked while a projection is open
  INLINE_PROJECTION_FRAMES_COMMITTED: "inlineProjectionFramesCommitted", // Extension -> Webview: { frames, definitionRevision } a first edit wrote the wrappers of every uncommitted frame; each carries its real address
  INLINE_PROJECTION_VIEW: "inlineProjectionView", // Extension -> Webview: { frames, address, definition, revisions, readOnly?, notice? } this client's inline-projection stack after an open, close, commit or re-resolution
  INLINE_PROJECTION_COMMIT_FAILED: "inlineProjectionCommitFailed", // Extension -> Webview: { requestId?, reason, error } an inline-projection edit was not committed to its parent
  RUN_INLINE_TEST: "runInlineTest", // Webview -> Extension: { address: INLINE, expectedDefinitionRevision, confirmWorkspaceCheckout?, acknowledgeParentOutputReads? } launch the Test run of one inline workflow (I4)
  INLINE_TEST_RUN_RESULT: "inlineTestRunResult", // Extension -> Webview: { status: launched | refused | needsConfirmation, ... } the answer to RUN_INLINE_TEST
  LOAD_INLINE_TEST_RUNS: "loadInlineTestRuns", // Webview -> Extension: { requestId, address: INLINE } list the Test runs of that inline path
  INLINE_TEST_RUNS_LOADED: "inlineTestRunsLoaded", // Extension -> Webview: request-correlated Test run list of one inline path, each labelled "Test run"
  INLINE_TEST_RUN_BADGES: "inlineTestRunBadges", // Extension -> Webview: { address, badges } wrapper rows of the viewed definition with a live or paused Test run at or below them
  COPY_INLINE_DEFINITION: "copyInlineDefinition", // Webview -> Extension: { requestId, address, source: { kind: lineage, workflowKey } | { kind: file, path } } build an inline copy of a workflow (writes nothing)
  INLINE_DEFINITION_COPIED: "inlineDefinitionCopied", // Extension -> Webview: { requestId, address, ok: true, definition, report } | { ok: false, code, message } the answer to COPY_INLINE_DEFINITION
  LOAD_INLINE_COPY_SOURCE: "loadInlineCopySource", // Webview -> Extension: { requestId, address, target } ask where the inline workflow at that step was copied from (I6)
  INLINE_COPY_SOURCE_LOADED: "inlineCopySourceLoaded", // Extension -> Webview: { requestId, address, target, source? } the recorded copy source of that step and whether it still exists
  EXTRACT_INLINE_DEFINITION: "extractInlineDefinition", // Webview -> Extension: { requestId, address, target, phase: preview | commit, targetPath?, mutation? } write a wrapper step's inline workflow to a new file and point the step at it (I12); preview writes nothing
  INLINE_DEFINITION_EXTRACTED: "inlineDefinitionExtracted", // Extension -> Webview: { requestId, address, target, phase, ok: true, report, content } | { ok: false, code, message, createdFile? } the answer to EXTRACT_INLINE_DEFINITION
  REQUEST_EXECUTION_PREVIEW: "requestExecutionPreview", // Webview -> Extension: compute one addressed dry-run snapshot
  EXECUTION_PREVIEW_RESULT: "executionPreviewResult", // Extension -> Webview: request-correlated redacted dry-run snapshot

  // Save Workflow - Webview <-> Extension
  SAVE_WORKFLOW_REQUEST: "saveWorkflowRequest", // Webview -> Extension: Request default save path/format
  SAVE_WORKFLOW_DIALOG_DATA: "saveWorkflowDialogData", // Extension -> Webview: Default path, format
  CHECK_SAVE_PATH: "checkSavePath", // Webview -> Extension: Check whether an export destination already exists
  SAVE_PATH_CHECKED: "savePathChecked", // Extension -> Webview: Addressed export destination check result
  SAVE_WORKFLOW: "saveWorkflow", // Webview -> Extension: { filePath, format } confirmed by user
  WORKFLOW_SAVED: "workflowSaved", // Extension -> Webview: { filePath } success
  WORKFLOW_SAVE_FAILED: "workflowSaveFailed", // Extension -> Webview: { error } failure
  SAVE_WORKFLOW_AS_TEMPLATE: "saveWorkflowAsTemplate", // Webview -> Extension: { name, scope, format } — snapshot current workflow as a custom template
  WORKFLOW_SAVED_AS_TEMPLATE: "workflowSavedAsTemplate", // Extension -> Webview: { templates, templateId } success (failure reuses WORKFLOW_SAVE_FAILED)
  CREATE_WORKFLOW_VARIANT: "createWorkflowVariant",
  WORKFLOW_VARIANT_CREATED: "workflowVariantCreated",
  WORKFLOW_VARIANT_FAILED: "workflowVariantFailed",
  BROWSE_SAVE_LOCATION: "browseSaveLocation", // Webview -> Extension: Request OS folder picker for the Save As location (VS Code panel only)
  SAVE_LOCATION_SELECTED: "saveLocationSelected", // Extension -> Webview: OS folder picker result { path }
  SELECT_SUB_WORKFLOW_STEP_FILE: "selectSubWorkflowStepFile", // Webview -> Extension: native file picker for the step editor's workflow file (VS Code panel only); { targetKey? } echoed on the reply
  NORMALIZE_SUB_WORKFLOW_STEP_FILE: "normalizeSubWorkflowStepFile", // Webview -> Extension: { filePath, targetKey?, validationOnly?, requestId? } — a hosted pick to normalize, or a typed path to validate
  SUB_WORKFLOW_STEP_FILE_SELECTED: "subWorkflowStepFileSelected", // Extension -> Webview: { path, targetKey? } — the picked file as a step's `workflow` reference (a refused file replies WORKFLOW_ACTION_FAILED instead)
  SUB_WORKFLOW_STEP_FILE_VALIDATED: "subWorkflowStepFileValidated", // Extension -> Webview: advisory typed-path result { requestId, filePath, error? }
  REQUEST_RUN_EXPORT_INFO: "requestRunExportInfo",
  RUN_EXPORT_INFO: "runExportInfo",
  EXPORT_RUN: "exportRun",
  SELECT_RUN_BUNDLE: "selectRunBundle",
  REQUEST_RUN_IMPORT_PREVIEW: "requestRunImportPreview",
  RUN_IMPORT_PREVIEW: "runImportPreview",
  IMPORT_RUN: "importRun",
  IMPORT_RUN_AND_CONTINUE: "importRunAndContinue",
  RUN_IMPORT_RESULT: "runImportResult",
  OPEN_IMPORTED_RUN: "openImportedRun",
  RUN_EXPORTED: "runExported",
  RUN_EXPORT_FAILED: "runExportFailed",

  // Multi-workflow coordination — Extension → Webview
  WORKFLOWS_LIST: "workflowsList", // Full list of loaded WorkflowSummary[]
  WORKFLOW_ADDED: "workflowAdded", // New workflow loaded: { summary: WorkflowSummary }
  WORKFLOW_DISMISSED: "workflowDismissed", // Workflow removed: { workflowId }
  WORKFLOW_SUMMARY_UPDATED: "workflowSummaryUpdated", // Execution state changed: { summary: WorkflowSummary }
  ACTIVE_WORKFLOW_CHANGED: "activeWorkflowChanged", // Active selection changed: { workflowId }

  // VS Code-hosted server — Extension → Webview
  SERVER_STARTED: "serverStarted", // Server started: { url: string; availableIps?: string[]; allInterfaces?: boolean; portFallback?: ServerPortFallbackInfo }
  SERVER_STOPPED: "serverStopped", // Server stopped
  SERVER_TOKEN_REGENERATED: "serverTokenRegenerated", // Token deleted; restart server to apply new token
  SERVER_RESTARTING: "serverRestarting", // Host -> every browser client, just before a restart: ServerRestartingMessage
  HOSTED_CLIENT_INFO: "hostedClientInfo", // Hosted server -> one browser client on READY: HostedClientInfoMessage

  // VS Code-hosted server — Webview → Extension
  REGENERATE_SERVER_TOKEN: "regenerateServerToken", // Request token regeneration
  GENERATE_SERVER_CERT: "generateServerCert", // Request self-signed cert generation → .ctrlyoke/certs/
  DOWNLOAD_SERVER_CERT: "downloadServerCert", // Save the TLS cert via a native Save dialog (VS Code panel only — no HTTP client to download through)

  // Pro license management — Webview → Extension
  ACTIVATE_LICENSE_KEY: "activateLicenseKey",
  IMPORT_LICENSE_FILE: "importLicenseFile",
  DEACTIVATE_LICENSE: "deactivateLicense",
  REQUEST_LICENSE_MACHINES: "requestLicenseMachines",
  REQUEST_ABOUT_INFO: "requestAboutInfo",
  ABOUT_INFO_UPDATED: "aboutInfoUpdated",
  CHECK_FOR_UPDATES: "checkForUpdates", // Webview -> Extension: {}
  ANSWER_UPDATE_CHECK_CONSENT: "answerUpdateCheckConsent", // Webview -> Extension: { enabled: boolean }
  START_SERVER_UPDATE: "startServerUpdate",
  CANCEL_SERVER_UPDATE_WAIT: "cancelServerUpdateWait",
  DISMISS_SERVER_UPDATE_FAILURE: "dismissServerUpdateFailure",
  REQUEST_SERVER_UPDATE_DETAILS: "requestServerUpdateDetails",
  SERVER_UPDATE_STATE_UPDATED: "serverUpdateStateUpdated",
  SERVER_UPDATE_DETAILS: "serverUpdateDetails",
  UPDATE_CHECK_STATUS_UPDATED: "updateCheckStatusUpdated", // Extension -> Webview: UpdateCheckStatusMessage
  UPDATE_CHECK_ACTION_FAILED: "updateCheckActionFailed", // Extension -> Webview: { action, error }
  REQUEST_LICENSE_SEAT_USAGE: "requestLicenseSeatUsage",
  DEACTIVATE_LICENSE_MACHINE: "deactivateLicenseMachine",

  // Pro license management — Extension → Webview
  LICENSE_MACHINES_UPDATED: "licenseMachinesUpdated",
  LICENSE_SEAT_USAGE_UPDATED: "licenseSeatUsageUpdated",
  LICENSE_ACTION_RESULT: "licenseActionResult",
  // License activation page (`/ws/license`) — Server → Page
  LICENSE_GATE_STATE: "licenseGateState", // { licenseAccess, acceptsCredentials }
  LICENSE_GATE_ENTITLED: "licenseGateEntitled", // Remote access is now allowed: reload into the dashboard

  // VS Code-hosted server — Extension → Webview
  SERVER_CERT_GENERATED: "serverCertGenerated", // Cert generated; settings updated with new paths
  SERVER_CERT_DOWNLOADED: "serverCertDownloaded", // Save dialog flow finished; saved=false if the user cancelled or the write failed

  // VS Code-hosted server — Extension → Webview (theme forwarding)
  CAPTURE_THEME_VARS: "captureThemeVars", // Request webview to capture --vscode-* CSS vars
  THEME_VARS_UPDATED: "themeVarsUpdated", // Broadcast updated theme vars to browser clients: { vars: Record<string, string> }

  // VS Code-hosted server — Webview → Extension (theme forwarding)
  THEME_VARS_CAPTURED: "themeVarsCaptured", // Webview captured CSS vars: { vars: Record<string, string> }

  // CLI Watch Mode — Extension → Webview
  CLI_WATCH_OUTPUT: "cliWatchOutput", // Live output update from CLI-managed workflow: { workflowId, stepIndex, output, prompt? }

  // Multi-workflow coordination — Webview → Extension
  GET_WORKFLOWS_LIST: "getWorkflowsList", // Request all loaded WorkflowSummary[]
  SWITCH_WORKFLOW: "switchWorkflow", // Switch active workflow: { workflowId }
  RUN_IN_NEW_WORKFLOW: "runInNewWorkflow",
  // Steer messages — webview → extension: send a categorized prompt to a live
  // AI-CLI PTY or headless control channel. Ignores prompt overrides.
  SEND_STEER_MESSAGE: "sendSteerMessage", // { workflowId, sessionId, text }
  INTERRUPT_HEADLESS_TURN: "interruptHeadlessTurn", // { workflowId, sessionId }
  HEADLESS_CONTROL_TARGET_CHANGED: "headlessControlTargetChanged",
  HEADLESS_APPROVAL_REQUEST_CHANGED: "headlessApprovalRequestChanged",
  RESPOND_TO_HEADLESS_APPROVAL: "respondToHeadlessApproval",

  // Stable run lifecycle controls — Webview → Extension
  EXECUTE_DRAFT: "executeDraft",
  SEED_NEW_RUN: "seedNewRun",
  PREPARE_NEW_RUN: "prepareNewRun",
  START_NEW_RUN_INSTEAD: "startNewRunInstead",
  CONTINUE_RUN: "continueRun",
  APPEND_AND_CONTINUE_RUN: "appendAndContinueRun",
  PAUSE_RUN: "pauseRun",
  CANCEL_PAUSE_RUN: "cancelPauseRun",
  RESUME_RUN: "resumeRun",
  STOP_RUN: "stopRun",
  STOP_CLI_RUN: "stopCliRun", // Kill the CLI process for a CLI-managed workflow: { workflowId }
  STOP_SIBLING_RUN: "stopSiblingRun", // Request a sibling VS Code or server owner to stop via its sentinel: { workflowId }
  STOP_CHILD_RUN: "stopChildRun", // Webview -> Extension: { address: InlineViewAddress } stop the live sub-workflow run a run-mode frame shows (only that child, never its parent)
  CONTINUE_CHILD_RUN: "continueChildRun", // Webview -> Extension: { address: InlineViewAddress, expectedDefinitionRevision } continue the joined sub-workflow run a run-mode frame shows directly (design §7.2), never its parent
  WORKSPACE_WORKTREE_OWNERSHIP: "workspaceWorktreeOwnership", // Extension -> Webview: current folder's managed-worktree ownership

  // Recent workflow management — Webview → Extension
  REMOVE_WORKFLOW_HISTORY: "removeWorkflowHistory", // Remove single history entry: { filePath }

  // MCP Manager — Webview ↔ Extension
  REQUEST_MCP_REGISTRY_SERVERS: "requestMcpRegistryServers", // Webview -> Extension: Load merged workspace+user ctrlyoke MCP registry
  SAVE_MCP_REGISTRY_SERVER: "saveMcpRegistryServer", // Webview -> Extension: Save one MCP registry entry { server, scope }
  DELETE_MCP_REGISTRY_SERVER: "deleteMcpRegistryServer", // Webview -> Extension: Delete one MCP registry entry { id, scope }
  REQUEST_MCP_LOCAL_SCAN: "requestMcpLocalScan", // Webview -> Extension: Scan local harness MCP configs for manager import
  REQUEST_MCP_REGISTRY_SEARCH: "requestMcpRegistrySearch", // Webview -> Extension: Search MCP registry for manager import
  EXPORT_MCP_TO_HARNESS: "exportMcpToHarness", // Webview -> Extension: Export managed MCP servers to a harness config
  DELETE_MCP_FROM_HARNESS: "deleteMcpFromHarness", // Webview -> Extension: Remove one or more MCP servers from a harness config
  MCP_REGISTRY_SERVERS_UPDATE: "mcpRegistryServersUpdate", // Extension -> Webview: { servers: ManagedMcpServer[], errors? }
  MCP_LOCAL_SCAN_RESULT: "mcpLocalScanResult", // Extension -> Webview: { servers: LocalMcpServerEntry[], error? }
  MCP_REGISTRY_SEARCH_RESULT: "mcpRegistrySearchResult", // Extension -> Webview: { servers: RegistryMcpEntry[], nextCursor?, error? }
  REQUEST_MCP_CONFIG_PREVIEW: "requestMcpConfigPreview", // Webview -> Extension: request a /mcp:<name> reference's resolved server config for the preview modal
  MCP_CONFIG_PREVIEW_RESULT: "mcpConfigPreviewResult", // Extension -> Webview: { mcpServerName, content, found } JSON for modal

  // Community templates (Templates tab, Community templates column) — Webview ↔ Extension
  REQUEST_COMMUNITY_TEMPLATE_INDEX: "requestCommunityTemplateIndex", // Webview -> Extension: { refresh? }
  COMMUNITY_TEMPLATE_INDEX_RESULT: "communityTemplateIndexResult", // Extension -> Webview: { templates, error? }
  INSTALL_COMMUNITY_TEMPLATE: "installCommunityTemplate", // Webview -> Extension: { id, scope }
  COMMUNITY_TEMPLATE_INSTALL_RESULT: "communityTemplateInstallResult", // Extension -> Webview: { id, scope, success, error?, localTemplateId? }
  UNINSTALL_COMMUNITY_TEMPLATE: "uninstallCommunityTemplate", // Webview -> Extension: { id, scope, clearSavedValues }
  COMMUNITY_TEMPLATE_UNINSTALL_RESULT: "communityTemplateUninstallResult", // Extension -> Webview: { id, scope, success, error? }

  // Language server manager — Webview ↔ Extension
  REQUEST_LSP_SERVERS: "requestLspServers",
  CLOSE_LSP_MANAGER: "closeLspManager",
  LSP_SERVERS_UPDATE: "lspServersUpdate",
  REQUEST_LSP_LOCAL_SCAN: "requestLspLocalScan",
  LSP_LOCAL_SCAN_RESULT: "lspLocalScanResult",
  SAVE_LSP_DEFINITION: "saveLspDefinition",
  DELETE_LSP_DEFINITION: "deleteLspDefinition",
  INSTALL_LSP_SERVER: "installLspServer",
  LSP_INSTALL_PROGRESS: "lspInstallProgress",
  RESTART_LSP_SERVER: "restartLspServer",
  REQUEST_LSP_APPROVAL: "requestLspApproval",
  STOP_LSP_SERVER: "stopLspServer",
  EXPORT_LSP_DEFINITION: "exportLspDefinition",
  LSP_EXPORT_RESULT: "lspExportResult",

  // Harness File Manager — Webview ↔ Extension
  REQUEST_HARNESS_FILES: "requestHarnessFiles", // Webview -> Extension: { fileType: "agent" | "skill" }
  HARNESS_FILES_RESULT: "harnessFilesResult", // Extension -> Webview: { files: ManagedFile[] }
  EXPORT_TO_HARNESS: "exportToHarness", // Webview -> Extension: { sourcePath, harnessId, fileType, overwrite? }
  IMPORT_TO_CTRLYOKE: "importToCtrlYoke", // Webview -> Extension: { sourcePath, fileType, overwrite? }
  DELETE_FROM_HARNESS: "deleteFromHarness", // Webview -> Extension: { name, harnessId, fileType }
  SYNC_ALL_TO_HARNESS: "syncAllToHarness", // Webview -> Extension: { files, targetHarnessId, fileType }
  DELETE_ALL_FROM_HARNESS: "deleteAllFromHarness", // Webview -> Extension: { harnessId, fileType }
  HARNESS_FILE_OP_RESULT: "harnessFileOpResult", // Extension -> Webview: { success, error?, files? }
  OPEN_HARNESS_DIR: "openHarnessDir", // Webview -> Extension: { harnessId, fileType }
  OPEN_HARNESS_DIR_RESULT: "openHarnessDirResult", // Extension -> Webview: { success, error? }

  // Skills registry (skills.sh) — Webview ↔ Extension
  REQUEST_SKILLS_REGISTRY_SEARCH: "requestSkillsRegistrySearch", // Webview -> Extension: { requestId, query } — an empty query asks for the bundled top-skills snapshot
  SKILLS_REGISTRY_SEARCH_RESULT: "skillsRegistrySearchResult", // Extension -> Webview: { requestId, skills: RegistrySkillEntry[], topSnapshotDate?, error? }
  REQUEST_SKILLS_REGISTRY_AUDITS: "requestSkillsRegistryAudits", // Webview -> Extension: { skills: { source, slug }[] }
  SKILLS_REGISTRY_AUDITS_RESULT: "skillsRegistryAuditsResult", // Extension -> Webview: { results: RegistrySkillAuditResult[] }
  REQUEST_REGISTRY_SKILL_LOCATION: "requestRegistrySkillLocation", // Webview -> Extension: { source, slug }
  REGISTRY_SKILL_LOCATION_RESULT: "registrySkillLocationResult", // Extension -> Webview: { source, slug, location?, error? }
  INSTALL_REGISTRY_SKILL: "installRegistrySkill", // Webview -> Extension: { location, scope, replace? }
  REGISTRY_SKILL_INSTALL_RESULT: "registrySkillInstallResult", // Extension -> Webview: { source, slug, success, error? }
  REQUEST_SKILLS_REGISTRY_UPDATE_CHECK: "requestSkillsRegistryUpdateCheck", // Webview -> Extension: {}
  SKILLS_REGISTRY_UPDATE_CHECK_RESULT: "skillsRegistryUpdateCheckResult", // Extension -> Webview: { results: SkillUpdateCheckResult[] }

  // Settings — Webview → Extension
  UPDATE_CONFIRM_DELETE: "updateConfirmDelete", // Update confirmDeleteOperations setting: { value: boolean }
  UPDATE_CONFIRM_CONTINUATION_DISCARD: "updateConfirmContinuationDiscard", // Update confirmContinuationDiscardOperations setting: { value: boolean }

  // Queue Position Control — Webview → Extension
  SET_START_POSITION: "setStartPosition",
  DISCARD_CONTINUATION: "discardContinuation",
  RESOLVE_RUN_DEFINITION_CHANGE: "resolveRunDefinitionChange", // Accept or restore a definition changed outside ctrlyoke: { address, decision }
  REORDER_PROMPTS: "reorderPrompts",
  UPDATE_CONFIRM_RESET: "updateConfirmReset",
  UPDATE_CONFIRM_RERUN: "updateConfirmRerun", // Update confirmRerunOperations setting: { value: RerunConfirmationMode }

  // Queue Position Control — Extension → Webview
  REORDER_PROMPTS_CONFIRMED: "reorderPromptsConfirmed",
  SUFFIX_EDIT_CONFIRMATION_REQUIRED: "suffixEditConfirmationRequired", // discardContinuation/startNewRunInstead hit unsaved rewound-suffix edits; { action, address, expectedDefinitionRevision, expectedDescriptorRevision }. Rendered as an in-app modal (never a native OS dialog) so hosted browser clients see it too.

  // Undo/Redo — Webview → Extension: sync restored state after undo/redo
  UNDO_REDO_SYNC: "undoRedoSync",

  // Prompt undo — Extension → Webview: live snapshot metadata after prompt completes
  STEP_UNDO_DATA_UPDATED: "stepUndoDataUpdated",
  // Prompt undo — Webview → Extension: request to restore files
  UNDO_PROMPT_CHANGES: "undoPromptChanges",
  // Prompt undo — Extension → Webview: result of restore operation
  UNDO_PROMPT_RESULT: "undoPromptResult",
  // Prompt undo — Extension → Webview: undo record updated (after undo/redo applied or on history load)
  UNDO_RECORD_UPDATED: "undoRecordUpdated",
  // Prompt undo — Webview → Extension: request to redo previously undone changes
  REDO_PROMPT_CHANGES: "redoPromptChanges",
  // Workflow undo — Webview → Extension: undo changes across multiple steps
  UNDO_WORKFLOW_CHANGES: "undoWorkflowChanges",
  // Workflow undo — Webview → Extension: redo changes across multiple steps
  REDO_WORKFLOW_CHANGES: "redoWorkflowChanges",

  // Terminal I/O — bidirectional between extension/server and webview
  TERMINAL_OUTPUT: "terminalOutput", // extension → webview: { workflowId, sessionId, data }
  TERMINAL_INPUT: "terminalInput", // webview → extension: { workflowId, sessionId, data }
  TERMINAL_RESIZE: "terminalResize", // webview → extension: { workflowId, sessionId, cols, rows }
  TERMINAL_STARTED: "terminalStarted", // extension → webview: TerminalStartedMessage (also refreshes existing session metadata)
  TERMINAL_ENDED: "terminalEnded", // extension → webview: { workflowId, sessionId, kind, exitCode }
  TERMINAL_REMOVED: "terminalRemoved", // extension → webview: { workflowId, sessionId } — drop the tab entirely; sent when any client closes a tab, and when the extension retires a terminal whose AI session a newly spawned process is taking over
  TERMINAL_OPEN_TABS: "terminalOpenTabs", // extension → one webview: TerminalOpenTabsMessage — sent at the end of every terminal replay so a client that missed TERMINAL_REMOVED while disconnected drops its stale tabs
  TERMINAL_SPAWN_SHELL: "terminalSpawnShell", // webview → extension: { workflowId } — the host starts the shell in the workflow's execution root (its worktree, if any)
  TERMINAL_RESTART_SHELL: "terminalRestartShell", // webview → extension: { workflowId, sessionId }
  TERMINAL_CLOSE_SHELL: "terminalCloseShell", // webview → extension: { workflowId, sessionId }
  TERMINAL_CLOSE_AI_CLI: "terminalCloseAiCli", // webview → extension: { workflowId, sessionId } — kills the still-running PTY when user dismisses a completed AI session
  TERMINAL_CONTROLLER_CHANGED: "terminalControllerChanged", // broadcast: { workflowId, sessionId, controllerClientId: string | undefined }
  TERMINAL_CLAIM_CONTROL: "terminalClaimControl", // webview → extension: { workflowId, sessionId }
  TERMINAL_SIZE_CHANGED: "terminalSizeChanged", // extension → all: { workflowId, sessionId, cols, rows } — controller's PTY dimensions for viewer sync
  TERMINAL_VIEWPORT_HINT: "terminalViewportHint", // webview → extension: { workflowId, sessionId, cols, rows } — controller's current viewport size (incl. while frozen/ended), used as the spawn size for the NEXT PTY so a harness paints its first frame at the real width. Change-gated on the webview.
  ACTIVE_TERMINAL_WORKFLOWS: "activeTerminalWorkflows", // extension → all: { workflows: { workflowId, workingFilePath? }[] } — global set of workflows with ≥1 running PTY, so every client can show the dropdown terminal icon regardless of which workflow it is currently viewing

  // Client identity — Extension → Webview once per connection
  CLIENT_ID_ASSIGNED: "clientIdAssigned", // { clientId: string }

  // Hosted browser connection liveness — handled by standalone-shim.js and
  // CtrlYokeHostedServer before messages enter the normal webview router.
  HOSTED_CONNECTION_HEARTBEAT: "hostedConnectionHeartbeat", // bidirectional probe: { id: string, sentAt: number }
  HOSTED_CONNECTION_HEARTBEAT_ACK: "hostedConnectionHeartbeatAck", // bidirectional response: { id: string }

  // Startup lifecycle — Extension → Webview
  STARTUP_COMPLETE: "startupComplete", // Extension → Webview: startup sequence done (with or without auto-load)
  WORKSPACE_INIT_REQUIRED: "workspaceInitRequired", // Extension → Webview: ctrlyoke not yet initialized in this workspace
  WORKSPACE_FOLDER_REQUIRED: "workspaceFolderRequired", // Extension → Webview: the window has no folder open

  // Workspace trust — Webview → Extension
  INITIALIZE_WORKSPACE: "initializeWorkspace", // Webview → Extension: user approved ctrlyoke initialization
  OPEN_WORKSPACE_FOLDER: "openWorkspaceFolder", // Webview → Extension: { picker: WorkspaceFolderPicker } — open a folder in this window

  // First-install layout tip — Extension ↔ Webview
  SHOW_LAYOUT_TIP: "showLayoutTip", // Extension → Webview: show first-install panel placement tip (first install only)
  LAYOUT_TIP_DISMISSED: "layoutTipDismissed", // Webview → Extension: user dismissed the layout tip; resume startup

  // Developer dashboard actions — Webview → Extension (dev builds only)
  DEV_BUILD_EXTENSION: "dev:buildExtension",
  DEV_BUILD_WEBVIEW: "dev:buildWebview",
  DEV_BUILD_ALL: "dev:buildAll",
  DEV_RELOAD_WINDOW: "dev:reloadWindow",
  DEV_RESTART_EXTENSION_HOST: "dev:restartExtensionHost",
  DEV_BUILD_EXTENSION_AND_RELOAD: "dev:buildExtensionAndReload",
  DEV_BUILD_WEBVIEW_AND_RELOAD: "dev:buildWebviewAndReload",
  DEV_BUILD_ALL_AND_RELOAD: "dev:buildAllAndReload",
  DEV_RUN_TESTS: "dev:runTests",
  DEV_SEND_TEST_NOTIFICATION: "dev:sendTestNotification",
  DEV_REQUEST_STATUS: "dev:requestStatus",

  // UX Snapshot capture — Webview → Extension (dev builds only)
  // Carries `markdown` (and optional `png`) serialized from the live UI; the
  // extension host writes it to .ctrlyoke/snapshots/. Distinct from the
  // routeDevAction commands above because it carries a payload.
  UX_SNAPSHOT_CAPTURE: "dev:uxSnapshotCapture",
  // UX Snapshot saved — Extension → Webview (dev builds only): carries the
  // workspace-relative `path` written, or an `error` string on failure.
  UX_SNAPSHOT_SAVED: "dev:uxSnapshotSaved",

  // Developer dashboard events — Extension → Webview (dev builds only)
  DEV_STATUS: "dev:status",
  DEV_BUILD_STARTED: "dev:buildStarted",
  DEV_BUILD_OUTPUT: "dev:buildOutput",
  DEV_BUILD_COMPLETED: "dev:buildCompleted",
  DEV_RESTARTING: "dev:restarting",
  DEV_COMMAND_UNAVAILABLE: "dev:commandUnavailable",

  // Extension -> Webview: sent by resolveWebviewView() so a retained webview
  // re-sends READY after an extension host restart
  RECONNECT: "reconnect",

  // Browser notification flow — bidirectional
  /** Webview -> Extension: check current browser notification permission state */
  BROWSER_NOTIFICATION_STATUS_REQUEST: "browserNotificationStatusRequest",
  /** Extension -> Webview: current browser notification permission state */
  BROWSER_NOTIFICATION_STATUS: "browserNotificationStatus",
  /** Webview -> Extension: request browser notification permission */
  BROWSER_NOTIFICATION_PERMISSION_REQUEST:
    "browserNotificationPermissionRequest",
  /** Extension -> Webview: result of browser notification permission request */
  BROWSER_NOTIFICATION_PERMISSION_RESULT: "browserNotificationPermissionResult",
  /** Extension/Hosted server -> Webview: structured completion notification event */
  NOTIFICATION_EVENT: "notificationEvent",
  /** Extension/Hosted server -> Webview: operational user feedback */
  USER_FEEDBACK: "userFeedback",
  /** Webview -> Extension: native VS Code operational user feedback */
  SHOW_NATIVE_FEEDBACK: "showNativeFeedback",
} as const;

export const HOSTED_WORKSPACE_FILE_CHANGED_EVENT =
  "ctrlyoke-workspace-file-changed";

/** Prompt-step fields supported by bulk property updates. */
export const BULK_EDITABLE_PROMPT_STEP_KEYS = [
  "enabled",
  "color",
  "harness",
  "model",
  "executionMode",
  "agent",
  "mcpServers",
  "hooks",
  "errorBehavior",
  "endCondition",
  "preCondition",
  "skills",
  "secrets",
  "priorContext",
  "additionalArgs",
  "toolPermissions",
  "sandbox",
  "sandboxMode",
] as const;

/** Stable action identifiers used by the license-management RPC responses. */
export const LICENSE_ACTIONS = {
  ACTIVATION_LIMIT: "licenseActivationLimit",
} as const;

// ============================================================================
// NOTIFICATION EVENT MODES - When to fire workflow/prompt completion notifications
// ============================================================================
export const NOTIFICATION_EVENT_MODES = {
  ALL: "all",
  FAILURES_ONLY: "failuresOnly",
  NONE: "none",
} as const;

export type NotificationEventMode =
  (typeof NOTIFICATION_EVENT_MODES)[keyof typeof NOTIFICATION_EVENT_MODES];

// ============================================================================
// BROWSER NOTIFICATION MODES - Whether/how browser notifications are delivered
// ============================================================================
export const BROWSER_NOTIFICATION_MODES = {
  CONNECTED_ONLY: "connectedOnly",
  PUSH: "push",
  NEVER: "never",
} as const;

export type BrowserNotificationMode =
  (typeof BROWSER_NOTIFICATION_MODES)[keyof typeof BROWSER_NOTIFICATION_MODES];

/** Permission states reported by the browser Notification API. */
export const BROWSER_NOTIFICATION_PERMISSION_STATES = {
  UNSUPPORTED: "unsupported",
  BLOCKED: "blocked",
  NEEDS_PERMISSION: "needs-permission",
  GRANTED: "granted",
} as const;

export type BrowserPermissionStatus =
  (typeof BROWSER_NOTIFICATION_PERMISSION_STATES)[keyof typeof BROWSER_NOTIFICATION_PERMISSION_STATES];

/** Browser document visibility states used by notification and badge flows. */
export const DOCUMENT_VISIBILITY_STATES = {
  VISIBLE: "visible",
} as const;

export const SERVICE_WORKER_BADGE_MESSAGE_TYPES = {
  INCREMENT_NOTIFICATION_BADGE: "ctrlyoke:incrementNotificationBadge",
  CLEAR_NOTIFICATION_BADGE: "ctrlyoke:clearNotificationBadge",
} as const;

export type ServiceWorkerBadgeMessageType =
  (typeof SERVICE_WORKER_BADGE_MESSAGE_TYPES)[keyof typeof SERVICE_WORKER_BADGE_MESSAGE_TYPES];

/**
 * Shared timing contract for hosted-browser WebSocket liveness. The raw
 * standalone shim receives these values through HostedStandaloneShimScript so
 * the server and browser cannot silently drift to incompatible thresholds.
 */
export const HOSTED_CONNECTION_LIVENESS = {
  HEARTBEAT_INTERVAL_MS: 30_000,
  SERVER_APPLICATION_ACK_TIMEOUT_MS: 60_000,
  CLIENT_STALE_TIMEOUT_MS: 45_000,
  CLIENT_WATCHDOG_INTERVAL_MS: 5_000,
  FOREGROUND_PROBE_TIMEOUT_MS: 8_000,
  BACKGROUND_REVALIDATE_MS: 30_000,
  /**
   * How long one connection attempt may take before the shim abandons it, by
   * how many attempts have timed out since the last successful open; the last
   * value repeats. The first is short because iOS can leave a socket stuck in
   * CONNECTING; the later ones let a high-latency link finish its handshake.
   */
  CONNECT_TIMEOUT_STEPS_MS: [1_800, 4_000, 8_000, 15_000],
  /** Timed-out attempts after which the dashboard calls the connection slow. */
  SLOW_CONNECTION_TIMEOUTS: 2,
} as const;

/** The hosted browser's socket, as the standalone shim reports it to React. */
export const HOSTED_TRANSPORT_STATES = {
  CONNECTING: "connecting",
  /** Still connecting, after `SLOW_CONNECTION_TIMEOUTS` timed-out attempts. */
  SLOW: "slow",
  CONNECTED: "connected",
  /** Gave up; the shim's connection banner offers a retry. */
  FAILED: "failed",
} as const;

export type HostedTransportState =
  (typeof HOSTED_TRANSPORT_STATES)[keyof typeof HOSTED_TRANSPORT_STATES];

/** Window event the shim fires after `window.__ctrlyokeTransportState` changes. */
export const HOSTED_TRANSPORT_STATE_EVENT = "cy-hosted-transport-state";

/**
 * Diagnostics for the hosted browser page itself (not the socket): the shim
 * records its own lifecycle in sessionStorage so a reload after an iOS memory
 * kill can be told apart from a clean reload or a network drop.
 */
export const HOSTED_PAGE_LIFECYCLE = {
  /** Inbound frames at or above this many characters are recorded before parse. */
  LARGE_INBOUND_MESSAGE_CHARS: 1_000_000,
} as const;

/** LSP method names shared by the hosted server and its browser protocol proxy. */
export const LSP_METHODS = {
  INITIALIZE: "initialize",
  INITIALIZED: "initialized",
  SHUTDOWN: "shutdown",
  EXIT: "exit",
  RENAME: "textDocument/rename",
  REFERENCES: "textDocument/references",
  APPLY_EDIT: "workspace/applyEdit",
  CONFIRM_WORKSPACE_RENAME: "ctrlyoke/confirmWorkspaceRename",
  APPLY_WORKSPACE_TEXT_EDITS: "ctrlyoke/applyWorkspaceTextEdits",
  DID_OPEN: "textDocument/didOpen",
  DID_CHANGE: "textDocument/didChange",
  DID_CLOSE: "textDocument/didClose",
  PUBLISH_DIAGNOSTICS: "textDocument/publishDiagnostics",
  DID_CHANGE_WATCHED_FILES: "workspace/didChangeWatchedFiles",
  WORKSPACE_SYMBOL: "workspace/symbol",
  DOCUMENT_SYMBOL: "textDocument/documentSymbol",
  WORKSPACE_SYMBOL_RESOLVE: "workspaceSymbol/resolve",
  CANCEL_REQUEST: "$/cancelRequest",
} as const;

/** Server-side close tells hosted LSP clients to look up and attach again. */
export const LSP_SESSION_INVALIDATION_CLOSE = {
  CODE: 4410,
  REASON: "Language server session ended; reconnect to refresh",
} as const;

export const LSP_SESSION_LOOKUP_REASONS = {
  NO_SERVER: "no server",
  LIMIT_REACHED: "limit reached",
  NEEDS_APPROVAL: "needs approval",
  UNTRUSTED: "untrusted",
  STOPPED: "stopped",
  /** ctrlyoke owns workflow and prompt files; no generic language server attaches. */
  CTRLYOKE_FILE: "ctrlyoke file",
} as const;

/** Whether a language-server request is user-visible or background work. */
export const LANGUAGE_SERVER_REQUEST_ORIGINS = {
  EDITOR: "editor",
  BACKGROUND: "background",
} as const;
export type LanguageServerRequestOrigin =
  (typeof LANGUAGE_SERVER_REQUEST_ORIGINS)[keyof typeof LANGUAGE_SERVER_REQUEST_ORIGINS];

export const HOSTED_ICON_FILES = {
  APP_ICON_PNG: "icon.png",
  // SVG used in the web app manifest and as the SVG apple-touch-icon. iOS 15+ uses
  // this for home screen icons. Deliberately opaque (solid BG_COLOR canvas) — iOS has
  // never rendered transparent PWA home-screen icons (it always fills a solid backdrop),
  // and Apple's Liquid Glass guidance for icons in general is to submit an opaque master
  // and let the system apply Clear/Tinted/Dark effects on top, not to author transparency
  // yourself.
  APP_ICON_SVG: "ctrlyoke-app-icon.svg",
  // Same mark as APP_ICON_SVG but rendered with a transparent canvas (only the keyface
  // shape carries the background color) — see ctrlyoke-icon.svg's keyface path. Same
  // 2-token recolor contract as the app icon.
  FAVICON_PNG: "ctrlyoke-icon-color.png",
  FAVICON_SVG: "ctrlyoke-icon-color.svg",
  // 180x180 PNG for the apple-touch-icon HTML link (used by the Add-to-Home-Screen preview
  // and as a PNG fallback for older iOS versions).
  APPLE_TOUCH_ICON_PNG: "apple-touch-icon.png",
} as const;

export const HOSTED_ICON_PATHS = {
  APP_ICON_PNG: `/${HOSTED_ICON_FILES.APP_ICON_PNG}`,
  // Dynamic SVG routes — served by CtrlYokeHostedServer with configurable colors.
  APP_ICON_SVG: `/app-icon.svg`,
  FAVICON_PNG: `/${HOSTED_ICON_FILES.FAVICON_PNG}`,
  // Dynamic SVG route — served by CtrlYokeHostedServer with configurable colors.
  FAVICON_SVG: `/favicon.svg`,
  APPLE_TOUCH_ICON_PNG: `/${HOSTED_ICON_FILES.APPLE_TOUCH_ICON_PNG}`,
} as const;

/**
 * Request header carrying the hosted server's access token, as an alternative
 * to `?token=`. Lower-case because Node lower-cases incoming header names.
 */
export const HOSTED_TOKEN_HEADER = "x-ctrlyoke-token";

/** The hosted server's public TLS-certificate download (no token required). */
export const HOSTED_CERT_DOWNLOAD = {
  PATH: "/cert",
  // `.crt`, not `.cer`: Android maps CONTENT_TYPE to `.crt` and appends it to
  // any name whose extension maps elsewhere, saving `ctrlyoke.cer.crt`.
  FILENAME: "ctrlyoke.crt",
  // The type Android's "Install a certificate → CA certificate" file picker
  // filters on, and the one that triggers iOS's profile-install prompt.
  CONTENT_TYPE: "application/x-x509-ca-cert",
} as const;

// ============================================================================
// COMPLETION NOTIFICATION KINDS - Structured completion event categories
// ============================================================================
export const COMPLETION_NOTIFICATION_KINDS = {
  WORKFLOW: "workflow",
  PROMPT: "prompt",
} as const;

export type CompletionNotificationKind =
  (typeof COMPLETION_NOTIFICATION_KINDS)[keyof typeof COMPLETION_NOTIFICATION_KINDS];

// ============================================================================
// COMPLETION NOTIFICATION SEVERITY - Visual/system notification level
// ============================================================================
export const NOTIFICATION_SEVERITY = {
  INFO: "info",
  WARNING: "warning",
  ERROR: "error",
} as const;

export type NotificationSeverity =
  (typeof NOTIFICATION_SEVERITY)[keyof typeof NOTIFICATION_SEVERITY];

// ============================================================================
// NOTIFICATION OUTCOME KINDS - Notification monitor result classifications
// ============================================================================
export const NOTIFICATION_OUTCOME_KINDS = {
  COMPLETION: "completion",
  ERROR: "error",
} as const;

export type NotificationOutcomeKind =
  (typeof NOTIFICATION_OUTCOME_KINDS)[keyof typeof NOTIFICATION_OUTCOME_KINDS];

// ============================================================================
// USER FEEDBACK SEVERITY - Visual level for transient dashboard feedback
// ============================================================================
export const USER_FEEDBACK_SEVERITY = {
  INFO: "info",
  SUCCESS: "success",
  WARNING: "warning",
  ERROR: "error",
} as const;

/** Script languages supported by the built-in end-condition starter templates. */
export const END_CONDITION_SCRIPT_TYPES = {
  PYTHON: "python",
  JAVASCRIPT: "javascript",
  SHELL: "shell",
  POWERSHELL: "powershell",
} as const;

export type EndConditionScriptType =
  (typeof END_CONDITION_SCRIPT_TYPES)[keyof typeof END_CONDITION_SCRIPT_TYPES];

/** Interpreter families used when dispatching script files by extension. */
export const SCRIPT_FILE_INTERPRETER_KINDS = {
  PYTHON: "python",
  NODE: "node",
  TYPESCRIPT: "typescript",
  SHELL: "shell",
  CMD: "cmd",
  POWERSHELL: "powershell",
} as const;

export type ScriptFileInterpreterKind =
  (typeof SCRIPT_FILE_INTERPRETER_KINDS)[keyof typeof SCRIPT_FILE_INTERPRETER_KINDS];

/** Static extension-to-interpreter dispatch for condition/script files. */
export const SCRIPT_FILE_INTERPRETERS = {
  ".py": SCRIPT_FILE_INTERPRETER_KINDS.PYTHON,
  ".js": SCRIPT_FILE_INTERPRETER_KINDS.NODE,
  ".mjs": SCRIPT_FILE_INTERPRETER_KINDS.NODE,
  ".cjs": SCRIPT_FILE_INTERPRETER_KINDS.NODE,
  ".ts": SCRIPT_FILE_INTERPRETER_KINDS.TYPESCRIPT,
  ".sh": SCRIPT_FILE_INTERPRETER_KINDS.SHELL,
  ".bat": SCRIPT_FILE_INTERPRETER_KINDS.CMD,
  ".cmd": SCRIPT_FILE_INTERPRETER_KINDS.CMD,
  ".ps1": SCRIPT_FILE_INTERPRETER_KINDS.POWERSHELL,
} as const;

export type ScriptFileExtension = keyof typeof SCRIPT_FILE_INTERPRETERS;

/** Interpreter names recognized in extensionless script shebangs. */
export const SCRIPT_SHEBANG_INTERPRETER_NAMES = {
  ENV: "env",
  PYTHON: "python",
  PYTHON3: "python3",
  NODE: "node",
} as const;

/** Windows executable extensions that may be launched without an interpreter. */
export const DIRECT_EXECUTABLE_EXTENSIONS = {
  EXE: ".exe",
  COM: ".com",
} as const;

export type UserFeedbackSeverity =
  (typeof USER_FEEDBACK_SEVERITY)[keyof typeof USER_FEEDBACK_SEVERITY];

// ============================================================================
// TOAST LEVEL MODES - Minimum severity threshold for operational toast/feedback
// ============================================================================
export const TOAST_LEVEL_MODES = {
  ALL: "all",
  WARNING_AND_ERROR: "warningAndError",
  ERROR_ONLY: "errorOnly",
  NONE: "none",
} as const;

export type ToastLevelMode =
  (typeof TOAST_LEVEL_MODES)[keyof typeof TOAST_LEVEL_MODES];

export function meetsToastLevel(
  severity: UserFeedbackSeverity,
  level: ToastLevelMode
): boolean {
  if (level === TOAST_LEVEL_MODES.NONE) return false;
  if (level === TOAST_LEVEL_MODES.ALL) return true;
  if (level === TOAST_LEVEL_MODES.ERROR_ONLY) {
    return severity === USER_FEEDBACK_SEVERITY.ERROR;
  }
  // WARNING_AND_ERROR
  return (
    severity === USER_FEEDBACK_SEVERITY.WARNING ||
    severity === USER_FEEDBACK_SEVERITY.ERROR
  );
}

// ============================================================================
// NOTIFICATION KINDS - Superset of completion notification kinds (includes hook events)
// ============================================================================
export const NOTIFICATION_KINDS = {
  WORKFLOW: COMPLETION_NOTIFICATION_KINDS.WORKFLOW,
  PROMPT: COMPLETION_NOTIFICATION_KINDS.PROMPT,
  HOOK: "hook",
} as const;

export type NotificationKind =
  (typeof NOTIFICATION_KINDS)[keyof typeof NOTIFICATION_KINDS];

// ============================================================================
// EXECUTION STATES - QueueState.status values
// ============================================================================
export const EXECUTION_STATES = {
  IDLE: "idle",
  RUNNING: "running",
  PAUSING: "pausing", // Pause requested; will pause after the current step completes
  PAUSED: "paused",
  STOPPED: "stopped", // Execution aborted, state preserved, can resume from current prompt
  CANCELLING: "cancelling", // Kill signal sent, waiting for process to die
  COMPLETED: "completed",
  ERROR: "error",
} as const;

/** Compact state labels for authored steps that have not started yet. */
export const HISTORY_STEP_STATES = {
  PENDING: "pending",
  /** The recorded history ended before the attempt's terminal event. */
  UNTERMINATED: "unterminated",
  /** A settled attempt whose terminal state was never recorded. */
  UNKNOWN: "unknown",
} as const;

/** Selector words accepted by `ctrlyoke history show`. */
export const HISTORY_SHOW_STEP_SELECTORS = {
  FINAL: "final",
  RUNNING: "running",
  LATEST: "latest",
} as const;

/** What `ctrlyoke wait --until` waits for. */
export const WAIT_UNTIL_MODES = {
  SETTLED: "settled",
  STEP_CHANGE: "step-change",
  ATTENTION: "attention",
} as const;

export type WaitUntilMode =
  (typeof WAIT_UNTIL_MODES)[keyof typeof WAIT_UNTIL_MODES];

/** What `ctrlyoke wait` returned on (`returnedOn` in its `--json` document). */
export const WAIT_RETURN_REASONS = {
  SETTLED: "settled",
  STEP_CHANGE: "step-change",
  ATTENTION: "attention",
  TIMEOUT: "timeout",
} as const;

export type WaitReturnReason =
  (typeof WAIT_RETURN_REASONS)[keyof typeof WAIT_RETURN_REASONS];

/** The change or condition behind a `ctrlyoke wait` step-change or attention return. */
export const WAIT_EVENT_KINDS = {
  STEP_STARTED: "step-started",
  STEP_ENDED: "step-ended",
  FINAL_PASS_STARTED: "final-pass-started",
  FINAL_PASS_ENDED: "final-pass-ended",
  STEP_FAILED: "step-failed",
  PAUSED: "paused",
  USAGE_GUARD_PAUSE: "usage-guard-pause",
  AWAITING_INPUT: "awaiting-input",
} as const;

/** `ctrlyoke wait --expect-start` with no value waits this many seconds. */
export const WAIT_EXPECT_START_DEFAULT_SECONDS = 30;

/** How long `wait` and `watchRun` ride out consecutive failed reads. */
export const RUN_WATCH_READ_ERROR_TOLERANCE_MS = 30_000;

export type WaitEventKind =
  (typeof WAIT_EVENT_KINDS)[keyof typeof WAIT_EVENT_KINDS];

export const HISTORY_SHOW_ATTEMPT_SELECTORS = {
  ALL: "all",
  LATEST: "latest",
  NUMBER: "number",
} as const;

/** Sort orders accepted by `ctrlyoke history list --sort`. */
export const HISTORY_LIST_SORT_ORDERS = {
  /** Newest latest-run start first; lineages without runs last. */
  LATEST: "latest",
  NAME: "name",
} as const;

export type HistoryListSortOrder =
  (typeof HISTORY_LIST_SORT_ORDERS)[keyof typeof HISTORY_LIST_SORT_ORDERS];

export type HistoryStepState =
  (typeof HISTORY_STEP_STATES)[keyof typeof HISTORY_STEP_STATES];

/** Parallel groups may fan out up to the configured global queue width. */
export const PARALLEL_GROUP_FAN_OUT_ENABLED = true;

/** Durable admission states for the currently executing parallel group. */
export const PARALLEL_GROUP_ADMISSION = {
  ACCEPTING: "accepting",
  CLOSING: "closing",
} as const;

export type ParallelGroupAdmission =
  (typeof PARALLEL_GROUP_ADMISSION)[keyof typeof PARALLEL_GROUP_ADMISSION];

/** Resolve the active width, retaining an explicit closed-gate override for tests. */
export function getEffectiveParallelGroupWidth(
  configuredWidth: number,
  fanOutEnabled: boolean = PARALLEL_GROUP_FAN_OUT_ENABLED
): number {
  return Math.min(
    configuredWidth,
    fanOutEnabled ? Number.POSITIVE_INFINITY : 1
  );
}

export const PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES = {
  INVALID_REFERENCE: "parallelGroup.preflight.invalidReference",
  SESSION_COLLISION: "parallelGroup.preflight.sessionCollision",
  HARNESS_UNAVAILABLE: "parallelGroup.preflight.harnessUnavailable",
  INTEGRATION_CREATION: "parallelGroup.preflight.integrationCreation",
  INTERACTIVE_MULTIPLEX: "parallelGroup.preflight.interactiveMultiplex",
  EFFECTIVE_WIDTH: "parallelGroup.preflight.effectiveWidth",
  MERGE_INTO_SHARED_ROOT: "parallelGroup.preflight.mergeIntoSharedRoot",
  WORKTREE_COLLISION: "parallelGroup.preflight.worktreeCollision",
} as const;

export type ParallelGroupPreflightDiagnosticCode =
  (typeof PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES)[keyof typeof PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES];

/** Reasons an insertion index was relocated around a parallel group. */
export const PARALLEL_GROUP_INSERT_RELOCATION_KINDS = {
  AFTER_PARALLEL_GROUP: "afterParallelGroup",
  BEFORE_PARALLEL_GROUP: "beforeParallelGroup",
} as const;

export type ParallelGroupInsertRelocationKind =
  (typeof PARALLEL_GROUP_INSERT_RELOCATION_KINDS)[keyof typeof PARALLEL_GROUP_INSERT_RELOCATION_KINDS];

/** Commands emitted by the workflow runtime state machine. */
export const WORKFLOW_RUNTIME_COMMANDS = {
  START_EXECUTION: "startExecution",
  PAUSE: "pause",
  CONFIRM_PAUSED: "confirmPaused",
  CANCEL_PAUSE: "cancelPause",
  RESUME: "resume",
  REQUEST_STOP: "requestStop",
  CONFIRM_STOPPED: "confirmStopped",
  COMPLETE: "complete",
  FAIL: "fail",
  REOPEN_FOR_CONTINUATION: "reopenForContinuation",
} as const;

/**
 * Terminal outcome tags for `workflow/completed` telemetry, derived from which
 * `WORKFLOW_RUNTIME_COMMANDS` terminal transition fired (COMPLETE/FAIL/CONFIRM_STOPPED).
 */
export const WORKFLOW_TELEMETRY_OUTCOMES = {
  SUCCESS: "success",
  ERROR: "error",
  CANCELLED: "cancelled",
} as const;

export type WorkflowTelemetryOutcome =
  (typeof WORKFLOW_TELEMETRY_OUTCOMES)[keyof typeof WORKFLOW_TELEMETRY_OUTCOMES];

/** Actions exposed by the workflow execution control buttons. */
export const WORKFLOW_EXECUTION_CONTROL_ACTIONS = {
  RUN_DRAFT: "run-draft",
  START_RUN: "start-run",
  RERUN: "rerun",
  RESTART: "restart",
  CONTINUE: "continue",
  PAUSE: "pause",
  CANCEL_PAUSE: "cancel-pause",
  RESUME: "resume",
  STOP: "stop",
  /** Inside an inline workflow: start a Test run of it (the Run slot's stand-in). */
  TEST_RUN: "test-run",
  NONE: "none",
} as const;

export type WorkflowExecutionControlAction =
  (typeof WORKFLOW_EXECUTION_CONTROL_ACTIONS)[keyof typeof WORKFLOW_EXECUTION_CONTROL_ACTIONS];

export type WorkflowRuntimeCommand =
  (typeof WORKFLOW_RUNTIME_COMMANDS)[keyof typeof WORKFLOW_RUNTIME_COMMANDS];

/** Lifecycle states in which a run may still be owned by an executor. */
export const ACTIVE_EXECUTION_STATES: ReadonlySet<ExecutionState> = new Set([
  EXECUTION_STATES.RUNNING,
  EXECUTION_STATES.PAUSING,
  EXECUTION_STATES.PAUSED,
  EXECUTION_STATES.CANCELLING,
]);

/**
 * Lifecycle states in which the current step may still be executing. PAUSING
 * lets the in-flight step finish before pausing, and CANCELLING waits for its
 * process to exit, so both still have a live step. PAUSED does not: by then the
 * step that was running when pause was pressed has completed.
 */
export const IN_FLIGHT_EXECUTION_STATES: ReadonlySet<ExecutionState> = new Set([
  EXECUTION_STATES.RUNNING,
  EXECUTION_STATES.PAUSING,
  EXECUTION_STATES.CANCELLING,
]);

// ============================================================================
// ACTION TYPES - Prompt editor actions (Run/Queue)
// ============================================================================
export const ACTION_TYPES = {
  RUN: "run", // Append to end + ensure workflow runs
  QUEUE: "queue", // Append to end, preserve current state
  RUN_NEXT: "runNext", // Append next (after current) + ensure workflow runs
  QUEUE_NEXT: "queueNext", // Append next (after current), preserve current state
  RUN_BEFORE_CURRENT: "runBeforeCurrent", // Insert before current + ensure workflow runs (stopped/idle with prompts)
  RUN_PARALLEL: "runParallel", // Append to the live group or promote the current step
} as const;

// ============================================================================
// STEP STATUS - PromptResult.status values
// ============================================================================
export const NO_TURN_STARTED_STATUS = "noTurnStarted" as const;

export const STEP_STATUS = {
  PENDING: "pending",
  SENT: "sent",
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
  SKIPPED: "skipped",
  NO_TURN_STARTED: NO_TURN_STARTED_STATUS,
} as const;

// ============================================================================
// FINAL PROMPT PHASES - Runtime phase values for finalStep orchestration
// ============================================================================
export const FINAL_STEP_PHASES = {
  QUEUE: "queue",
  FINAL_STEP: "finalStep",
} as const;

/**
 * Child runs live under their parent run: `children/<segment>/<attempt>/`.
 * A final-step pass's segment is `final-<pass>` (1-based).
 */
export const CHILD_RUN_LAYOUT = {
  CHILDREN_DIR: "children",
  FINAL_PREFIX: "final-",
  UUID_SEGMENT_LENGTH: 12,
} as const;

// ============================================================================
// STEP KEYS - Durable step identity formats (I10)
// ============================================================================
/**
 * Step-key formats that are not random UUIDs. A launching parent gives its
 * child's queue steps positional IDs (`p1`, `p2`, a parallel-group member
 * `p3.2`); the `finalStep` has no per-run ID and is keyed by a constant.
 */
export const STEP_KEY_FORMAT = {
  POSITIONAL_PREFIX: "p",
  GROUP_MEMBER_SEPARATOR: ".",
  FINAL_STEP: "finalStep",
  /** Joins the segments of an inline path into one key; no step ID or positional key contains it. */
  INLINE_PATH_SEPARATOR: "/",
  /** Placeholder path segment of an uncommitted inline frame, until its wrapper is written and gets a real key. */
  PENDING_PREFIX: "pending-",
} as const;

/**
 * The stable ids a run file stores inside an inline sub-workflow body: a queue
 * step or parallel member keeps `_runtime.stepId`, a `parallel` item keeps
 * `_runtime.groupId`. A group's positional id is `inline-<k>`.
 */
export const INLINE_ID_FORMAT = {
  STEP_ID_KEY: "stepId",
  GROUP_ID_KEY: "groupId",
  GROUP_PREFIX: "inline-",
} as const;

// ============================================================================
// STATUS MESSAGE SEVERITY - Visual severity levels for status messages
// ============================================================================
export const STATUS_MESSAGE_SEVERITY = {
  INFO: "info",
  WARNING: "warning",
  ERROR: "error",
} as const;

// ============================================================================
// FILE OPERATION STATUS - Status values for file operations (Edit, Write, Read)
// ============================================================================
export const OPERATION_STATUS = {
  INITIATED: "initiated",
  COMPLETED: "completed",
  FAILED: "failed",
} as const;

// ============================================================================
// SCRIPT VERDICT OUTCOMES - Results of script/pre-condition/end-condition evaluation
// ============================================================================
export const SCRIPT_VERDICT_OUTCOMES = {
  PASSED: "passed",
  FAILED: "failed",
  ERRORED: "errored",
} as const;

export type ScriptVerdictOutcome =
  (typeof SCRIPT_VERDICT_OUTCOMES)[keyof typeof SCRIPT_VERDICT_OUTCOMES];

// ============================================================================
// PROMPT FILE RESOLUTION STATUSES - Prompt reference lookup results
// ============================================================================
export const PROMPT_FILE_RESOLUTION_STATUSES = {
  MISSING: "missing",
  UNREADABLE: "unreadable",
  EMPTY: "empty",
  RESOLVED: "resolved",
} as const;

/** How a working file reload is applied to the current queue. */
export const PROMPT_FILE_RELOAD_MODES = {
  REPLACE: "replace",
  MERGE: "merge",
  AUTO: "auto",
} as const;

export type PromptFileReloadMode =
  (typeof PROMPT_FILE_RELOAD_MODES)[keyof typeof PROMPT_FILE_RELOAD_MODES];

export type PromptFileResolutionStatus =
  (typeof PROMPT_FILE_RESOLUTION_STATUSES)[keyof typeof PROMPT_FILE_RESOLUTION_STATUSES];

// ============================================================================
// PROJECT STATE STATUSES - Persisted project and runner inspection results
// ============================================================================
export const PROJECT_STATE_PATH_STATUSES = {
  PRESENT: "present",
  MISSING: "missing",
  UNKNOWN: "unknown",
} as const;

export type ProjectStatePathStatus =
  (typeof PROJECT_STATE_PATH_STATUSES)[keyof typeof PROJECT_STATE_PATH_STATUSES];

export const PROJECT_RUNNER_STATUSES = {
  NONE: "none",
  LIVE: "live",
  UNKNOWN: "unknown",
} as const;

export type ProjectRunnerStatus =
  (typeof PROJECT_RUNNER_STATUSES)[keyof typeof PROJECT_RUNNER_STATUSES];

// ============================================================================
// CLIENT IDS - Well-known client identifiers for the dashboard viewer registry
// ============================================================================
/** The VS Code sidebar/panel client. Always registered at startup. */
export const PANEL_CLIENT_ID = "panel" as const;
/** Client identity used for runs started by the workflow scheduler. */
export const SCHEDULER_CLIENT_ID = "scheduler" as const;
/** Prefix for all browser WebSocket client IDs (e.g. "browser:1"). */
export const BROWSER_CLIENT_PREFIX = "browser:" as const;

// ============================================================================
// HARNESS IDS - Harness/framework modes for execution
// ============================================================================
export const HARNESS_IDS = {
  COPILOT_CLI: "copilot-cli",
  CLAUDE_CLI: "claude-cli",
  CODEX_CLI: "codex-cli",
  OPENCODE_CLI: "opencode-cli",
  QWEN_CLI: "qwen-cli",
  ANTIGRAVITY_CLI: "antigravity-cli",
} as const;

export const LSP_EXPORT_TARGET_IDS = {
  QWEN_WORKSPACE: "qwen-workspace-lsp",
  COPILOT_WORKSPACE: "copilot-workspace-lsp",
  COPILOT_USER: "copilot-user-lsp",
  OPENCODE_WORKSPACE: "opencode-workspace-lsp",
  OPENCODE_USER: "opencode-user-lsp",
  CCLSP_WORKSPACE: "cclsp-workspace",
} as const;
export type LspExportTargetId =
  (typeof LSP_EXPORT_TARGET_IDS)[keyof typeof LSP_EXPORT_TARGET_IDS];

/**
 * Every harness in alphabetical order. ctrlyoke favours no harness: pickers
 * list them in this order, and an auto-detected default harness is the first
 * one in this order that is installed.
 */
export const HARNESS_DISPLAY_ORDER: readonly HarnessId[] = [
  HARNESS_IDS.ANTIGRAVITY_CLI,
  HARNESS_IDS.CLAUDE_CLI,
  HARNESS_IDS.CODEX_CLI,
  HARNESS_IDS.COPILOT_CLI,
  HARNESS_IDS.OPENCODE_CLI,
  HARNESS_IDS.QWEN_CLI,
];

const HARNESS_ID_SET: ReadonlySet<string> = new Set(Object.values(HARNESS_IDS));

/** Whether `value` names one of the supported harnesses. */
export function isHarnessId(value: unknown): value is HarnessId {
  return typeof value === "string" && HARNESS_ID_SET.has(value);
}

/** `defaults.harness` value meaning "use the first installed harness". */
export const AUTO_DETECT_HARNESS = "" as const;

/** The first harness in {@link HARNESS_DISPLAY_ORDER} that `isAvailable` accepts. */
export function pickFirstAvailableHarness(
  isAvailable: (harnessId: HarnessId) => boolean
): HarnessId | undefined {
  return HARNESS_DISPLAY_ORDER.find(isAvailable);
}

/** Harnesses whose global statusline can be managed by ctrlyoke. */
export const STATUS_LINE_HARNESS_IDS = {
  CLAUDE: HARNESS_IDS.CLAUDE_CLI,
  ANTIGRAVITY: HARNESS_IDS.ANTIGRAVITY_CLI,
  COPILOT: HARNESS_IDS.COPILOT_CLI,
  QWEN: HARNESS_IDS.QWEN_CLI,
} as const;

export type StatusLineHarnessId =
  (typeof STATUS_LINE_HARNESS_IDS)[keyof typeof STATUS_LINE_HARNESS_IDS];

export function isStatusLineHarnessId(
  value: unknown
): value is StatusLineHarnessId {
  return Object.values(STATUS_LINE_HARNESS_IDS).some((id) => id === value);
}

/** Stable script filenames used by harness configuration and the launcher. */
export const STATUSLINE_SCRIPT_FILE_NAMES: Record<StatusLineHarnessId, string> =
  {
    [STATUS_LINE_HARNESS_IDS.CLAUDE]: "ctrlyoke-claude-statusline.js",
    [STATUS_LINE_HARNESS_IDS.ANTIGRAVITY]: "ctrlyoke-antigravity-statusline.js",
    [STATUS_LINE_HARNESS_IDS.COPILOT]: "ctrlyoke-copilot-statusline.js",
    [STATUS_LINE_HARNESS_IDS.QWEN]: "ctrlyoke-qwen-statusline.js",
  };

/** Claude tool names used by provider-specific execution state tracking. */
export const CLAUDE_TOOL_NAMES = {
  AGENT: "Agent",
  MONITOR: "Monitor",
  TASK_STOP: "TaskStop",
  ASK_USER_QUESTION: "AskUserQuestion",
  MULTI_EDIT: "multiedit",
} as const;

/** Metrics available in the workspace harness-share breakdown. */
export const HARNESS_SHARE_METRICS = {
  AI_STEPS: "ai-steps",
  TOKENS: "tokens",
} as const;

// ============================================================================
// TOKEN USAGE - Provenance and aggregate coverage
// ============================================================================
export const TOKEN_TOTAL_CONFIDENCE = {
  /** Provider reported a cumulative total for the whole attempt. */
  PROVIDER: "provider",
  /** Summed from provider per-turn usage by a ctrlyoke parser, including cache-netted totals. */
  ACCUMULATED: "accumulated",
  /** Known to be incomplete (e.g. a harness that only reports the last turn). */
  PARTIAL: "partial",
} as const;

export const WORKFLOW_TOKEN_COVERAGE = {
  COMPLETE: "complete",
  PARTIAL: "partial",
} as const;

export const ATTEMPT_COST_SOURCES = {
  /** The harness itself reported dollars (Claude `total_cost_usd`, OpenCode `part.cost`). */
  HARNESS_REPORTED: "harness-reported",
  /** Computed by ctrlyoke from the bundled price table. */
  PRICE_TABLE: "price-table",
  /** Computed from a user-supplied per-harness/model override. */
  USER_OVERRIDE: "user-override",
} as const;

// ============================================================================
// WORKSPACE STATS - Lifetime rollup and backfill state
// ============================================================================
export const RUN_OUTCOME_BUCKETS = {
  COMPLETED: "completed",
  STOPPED: "stopped",
  ERROR: "error",
} as const;

export const WORKSPACE_STATS_BACKFILL_STATES = {
  IDLE: "idle",
  RUNNING: "running",
  COMPLETE: "complete",
  ERROR: "error",
} as const;

export const ATTEMPT_COST_CONFIDENCE = {
  COMPLETE: "complete",
  PARTIAL: "partial",
} as const;

export const ATTEMPT_COST_NOTE_CODES = {
  HARNESS_DIVERGENCE: "harness-divergence",
  /** Cache reads were priced at the full input rate because the model has no
   *  known cache-read rate, so the estimate is an upper bound. */
  CACHE_READ_UPPER_BOUND: "cache-read-upper-bound",
} as const;

export const ATTEMPT_COST_UNAVAILABLE_REASONS = {
  UNKNOWN_MODEL: "unknown-model",
  PARTIAL_TOKENS: "partial-tokens",
  UNVERIFIED_TOKEN_SEMANTICS: "unverified-token-semantics",
  MISSING_HARNESS_COST: "missing-harness-cost",
} as const;

/** How a harness reports cache-read tokens relative to its input count. */
export const ATTEMPT_COST_CACHE_RELATIONSHIPS = {
  SUBSET: "subset",
  DISJOINT: "disjoint",
  UNKNOWN: "unknown",
} as const;

/** How separately reported reasoning tokens relate to billed output. */
export const ATTEMPT_COST_REASONING_RELATIONSHIPS = {
  INCLUDED_IN_OUTPUT: "included-in-output",
  DISJOINT: "disjoint",
  UNREPORTED: "unreported",
  UNKNOWN: "unknown",
} as const;

// ============================================================================
// HARNESS USAGE - Normalized provider and observed-usage discriminants
// ============================================================================
export const HARNESS_QUOTA_SOURCES = {
  PROVIDER_LIVE: "provider-live",
  PROVIDER_LOG: "provider-log",
  ENTERPRISE_API: "enterprise-api",
  UNAVAILABLE: "unavailable",
} as const;

export const HARNESS_USAGE_WINDOW_KINDS = {
  ROLLING: "rolling",
  DAILY: "daily",
  WEEKLY: "weekly",
  MONTHLY: "monthly",
  UNKNOWN: "unknown",
} as const;

const USAGE_WINDOW_WEEK_MINUTES = 7 * 24 * 60;

/** Derive a rate-limit window's display kind from its duration alone, not a provider bucket name. */
export function usageWindowKind(
  windowMinutes: number
): (typeof HARNESS_USAGE_WINDOW_KINDS)["ROLLING" | "WEEKLY"] {
  return windowMinutes >= USAGE_WINDOW_WEEK_MINUTES
    ? HARNESS_USAGE_WINDOW_KINDS.WEEKLY
    : HARNESS_USAGE_WINDOW_KINDS.ROLLING;
}

/**
 * Format a rate-limit window's duration into a short display label, e.g. "week",
 * "day", "5h". Single-sourced so every harness's rolling windows read consistently
 * instead of each provider's normalizer inventing its own phrasing.
 */
export function formatUsageWindowLabel(windowMinutes: number): string {
  return formatSharedUsageWindowLabel(windowMinutes);
}

export const HARNESS_OBSERVED_PERIODS = {
  DAILY: "daily",
  WEEKLY: "weekly",
  MONTHLY: "monthly",
} as const;

export const HARNESS_USAGE_CONFIDENCE = {
  EXACT: "exact",
  APPROXIMATE: "approximate",
  LAST_KNOWN: "last-known",
} as const;

export const HARNESS_USAGE_UNITS = {
  TOKENS: "tokens",
  CREDITS: "credits",
  REQUESTS: "requests",
  PERCENT: "percent",
  UNKNOWN: "unknown",
} as const;

/** Freshness windows for normalized provider snapshots. */
export const HARNESS_USAGE_FRESHNESS_MS = {
  PROVIDER_LIVE: 5 * 60 * 1000,
  PROVIDER_LOG: 15 * 60 * 1000,
} as const;

/** Safe, non-provider-specific status codes surfaced by compact usage chips. */
export const HARNESS_USAGE_STATUS_CODES = {
  AUTH_REQUIRED: "auth-required",
  UNSUPPORTED_AUTH_MODE: "unsupported-auth-mode",
  /**
   * Quota is pushed by an active statusline sidecar (Claude, Antigravity),
   * not pulled by a standalone probe, and no push has landed yet in this
   * environment. Distinct from a provider that structurally never reports
   * quota — see HARNESS_QUOTA_SOURCES.UNAVAILABLE usage in those providers.
   */
  SIDECAR_PENDING: "sidecar-pending",
} as const;

/** Delay used to coalesce repeated usage refresh requests. */
export const HARNESS_USAGE_REFRESH_DEBOUNCE_MS = 100;

// ============================================================================
// EXECUTION PREVIEW - Shared preview contract discriminants and limits
// ============================================================================
export const PREVIEW_SCOPES = {
  WORKFLOW: "workflow",
  STEP: "step",
} as const;

export const PREVIEW_MUTATION_SCOPES = {
  RUN_LOCAL: "run-local",
  SHARED: "shared",
} as const;

export const PREVIEW_STATUSES = {
  CHECKING: "checking",
  READY: "ready",
} as const;

/** Navigation selection used by the workflow-level execution preview. */
export const PREVIEW_RAIL_SELECTIONS = {
  OVERVIEW: "overview",
} as const;

export const PREVIEW_STEP_TYPES = {
  PROMPT: "prompt",
  SCRIPT: "script",
  WORKFLOW: "workflow",
} as const;

export const PREVIEW_PERMISSION_ACTIONS = {
  ALLOW: "allow",
  DENY: "deny",
} as const;

/**
 * Why a workspace sensitive setting value is withheld by the trust filter:
 * awaiting a decision, or denied.
 */
export const WITHHELD_SETTING_STATES = {
  PENDING: "pending",
  DENIED: "denied",
} as const;
export type WithheldSettingState =
  (typeof WITHHELD_SETTING_STATES)[keyof typeof WITHHELD_SETTING_STATES];

/** Dashboard wording for each withheld state, e.g. "Workspace value denied". */
export const WITHHELD_SETTING_STATE_LABELS: Record<
  WithheldSettingState,
  string
> = {
  [WITHHELD_SETTING_STATES.PENDING]: "pending approval",
  [WITHHELD_SETTING_STATES.DENIED]: "denied",
};

/** Durable trust-store decisions shared by workspace trust stores. */
export const TRUST_DECISIONS = {
  ALLOW: "allow",
  DENY: "deny",
} as const;

export const EXTERNAL_FILE_TRUST_SCOPES = {
  USER: "user",
  WORKSPACE: "workspace",
} as const;

/** Answers to the warning before trusting a root or home folder. */
export const EXTERNAL_FILE_TRUST_WARNING_ANSWERS = {
  CANCEL: "cancel",
  CONFIRM: "confirm",
} as const;

/** What the user decided in the "Open external file" dialog. */
export const EXTERNAL_FILE_TRUST_RESULTS = {
  DENIED: "denied",
  /** Open this file now; also the value of the dialog's Open once choice. */
  OPEN_ONCE: "openOnce",
  TRUSTED: "trusted",
} as const;

export type ExternalFileTrustResult =
  (typeof EXTERNAL_FILE_TRUST_RESULTS)[keyof typeof EXTERNAL_FILE_TRUST_RESULTS];

/** How a path outside the workspace may be opened (`ExternalFileAccess.ts`). */
export const EXTERNAL_FILE_ACCESS_KINDS = {
  TRUSTED_FOLDER: "trustedFolder",
  OPENED_ONCE: "openedOnce",
  UNTRUSTED: "untrusted",
} as const;

export type ExternalFileAccessKind =
  (typeof EXTERNAL_FILE_ACCESS_KINDS)[keyof typeof EXTERNAL_FILE_ACCESS_KINDS];

export const PREVIEW_PERMISSION_RULE_STATUSES = {
  APPLIED: "applied",
  IGNORED: "ignored",
  PARTIAL: "partial",
  UNVERIFIED: "unverified",
} as const;

export const PREVIEW_PROPERTY_SOURCES = {
  PROMPT: "prompt",
  WORKFLOW: "workflow",
  GLOBAL_DEFAULT: "global-default",
} as const;

export const PREVIEW_PROMPT_CATEGORIES = {
  AGENT_INSTRUCTIONS: "agent-instructions",
  SECRETS: "secrets",
  SKILL_CONTENT: "skill-content",
  PROMPT_TEXT: "prompt-text",
  PRIOR_CONTEXT: "prior-context",
  INLINE_REFERENCE: "inline-reference",
  FILE_REFERENCE: "file-reference",
  IMAGE_METADATA: "image-metadata",
} as const;

export const PREVIEW_PROMPT_CATEGORY_LABELS: Record<
  PreviewPromptCategory,
  string
> = {
  "agent-instructions": "Agent instructions",
  secrets: "Available secrets",
  "skill-content": "Skill content",
  "prompt-text": "Prompt text",
  "prior-context": "Prior context",
  "inline-reference": "Excerpts",
  "file-reference": "File reference",
  "image-metadata": "Image metadata",
};

export const PREVIEW_TRUNCATION_REASONS = {
  REFERENCE: "reference",
  OVER_INLINE_CAP: "over-inline-cap",
  CHUNK_COLLAPSED: "chunk-collapsed",
  BODY_BUDGET: "body-budget",
  NOT_YET_AVAILABLE: "not-yet-available",
} as const;

export const PREVIEW_TRUNCATION_REASON_COPY: Record<
  PreviewTruncationReason,
  string
> = {
  [PREVIEW_TRUNCATION_REASONS.REFERENCE]:
    "The harness receives this as a file reference directly in the prompt, not the file's inline content.",
  [PREVIEW_TRUNCATION_REASONS.OVER_INLINE_CAP]:
    "Preview only: this chunk's body is hidden because it exceeds the inline content cap. The harness still receives it in full via the referenced file.",
  [PREVIEW_TRUNCATION_REASONS.CHUNK_COLLAPSED]:
    "Modal view is collapsed: expand this chunk to inspect its body.",
  [PREVIEW_TRUNCATION_REASONS.BODY_BUDGET]:
    "Preview only: the dry-run preview budget cut off this chunk's body here. The harness still receives it in full.",
  [PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE]:
    "No prior context to preview yet: this reference resolves against run history that doesn't exist until the step runs.",
};

/** Total UTF-8 body budget for one serialized execution preview. */
export const MAX_PREVIEW_BODY_BYTES = 1024 * 1024;

// ============================================================================
// CAPABILITY VOCABULARY - Shared compatibility contract discriminants
// ============================================================================
export const CAPABILITY_FIDELITIES = {
  EXACT: "exact",
  PARTIAL: "partial",
  UNSUPPORTED: "unsupported",
} as const;

export const CAPABILITY_MECHANISMS = {
  NATIVE: "native",
  TRANSLATED_CLI: "translated-cli",
  WORKSPACE_CONFIG: "workspace-config",
  MIXED: "mixed",
  NONE: "none",
} as const;

export const CAPABILITY_VERIFICATION_STATUSES = {
  VERIFIED: "verified",
  UNKNOWN: "unknown",
} as const;

export const CAPABILITY_VERIFICATION_KINDS = {
  BEHAVIORAL_TEST: "behavioral-test",
  MANUAL: "manual",
} as const;

export const CAPABILITY_VERIFICATION_BASES = {
  CLI_VERSION: "cli-version",
} as const;

export const CAPABILITY_DOMAINS = {
  PERMISSIONS: "permissions",
  PROMPT_INPUTS: "promptInputs",
  HEADLESS_CONTROL: "headlessControl",
  HOOKS: "hooks",
  MCP: "mcp",
  SANDBOX: "sandbox",
  REASONING: "reasoning",
} as const;

export const EFFECTIVE_SANDBOX_KINDS = {
  ON: "on",
  OFF: "off",
  HARNESS: "harness",
} as const;
export const SANDBOX_UI_LABELS = {
  FIELD: "Sandbox",
  MODE_FIELD: "Sandbox mode",
  INHERIT: "Inherit",
  ON: "On",
  OFF: "Off",
  /** `sandbox: null`: ctrlyoke passes no sandbox flags. */
  NONE: "None",
  SANDBOXED: "Sandboxed",
  NOT_SANDBOXED: "Sandbox off",
  HARNESS_SETTING: "Harness setting",
} as const;
export const SANDBOX_SELECTIONS = {
  INHERIT: "inherit",
  ON: "on",
  OFF: "off",
  NONE: "none",
} as const;
export type SandboxSelection =
  (typeof SANDBOX_SELECTIONS)[keyof typeof SANDBOX_SELECTIONS];
/**
 * An authored `sandbox` value: `true` turns the harness's sandbox on, `false`
 * turns it off, `null` passes no sandbox flags (the harness's own settings
 * apply). `undefined` inherits.
 */
export type SandboxRequest = boolean | null;
/** The Inherit / On / Off / None choices every Sandbox control offers, in order. */
export const SANDBOX_SELECT_OPTIONS: readonly {
  readonly value: SandboxSelection;
  readonly label: string;
}[] = [
  { value: SANDBOX_SELECTIONS.INHERIT, label: SANDBOX_UI_LABELS.INHERIT },
  { value: SANDBOX_SELECTIONS.ON, label: SANDBOX_UI_LABELS.ON },
  { value: SANDBOX_SELECTIONS.OFF, label: SANDBOX_UI_LABELS.OFF },
  { value: SANDBOX_SELECTIONS.NONE, label: SANDBOX_UI_LABELS.NONE },
];

/** Label for a resolved sandbox value; `null` (or nothing at all) means no sandbox flags. */
export function sandboxValueLabel(value: SandboxRequest | undefined): string {
  return value === true
    ? SANDBOX_UI_LABELS.ON
    : value === false
      ? SANDBOX_UI_LABELS.OFF
      : SANDBOX_UI_LABELS.NONE;
}

/**
 * Sandbox choices with the Inherit option naming what it resolves to, e.g.
 * "Inherit (Off)". Pass the value the level above resolves to: the workflow's
 * (else `defaults.sandbox`) for a step, `defaults.sandbox` for a workflow.
 */
export function sandboxSelectOptions(inherited: SandboxRequest | undefined): {
  value: SandboxSelection;
  label: string;
}[] {
  return SANDBOX_SELECT_OPTIONS.map((option) =>
    option.value === SANDBOX_SELECTIONS.INHERIT
      ? {
          ...option,
          label: `${SANDBOX_UI_LABELS.INHERIT} (${sandboxValueLabel(inherited)})`,
        }
      : { ...option }
  );
}

/**
 * Choices for `defaults.sandbox` itself: nothing sits above it (removing the
 * key restores the shipped `false`), so there is no Inherit option.
 */
export function defaultSandboxSelectOptions(): {
  value: SandboxSelection;
  label: string;
}[] {
  return SANDBOX_SELECT_OPTIONS.filter(
    (option) => option.value !== SANDBOX_SELECTIONS.INHERIT
  ).map((option) => ({ ...option }));
}

/** Convert an authored sandbox override to the dashboard's select value. */
export function sandboxSelectionFromValue(
  value: SandboxRequest | undefined
): SandboxSelection {
  return value === undefined
    ? SANDBOX_SELECTIONS.INHERIT
    : value === null
      ? SANDBOX_SELECTIONS.NONE
      : value
        ? SANDBOX_SELECTIONS.ON
        : SANDBOX_SELECTIONS.OFF;
}

/** Convert the dashboard's select value back to an authored override. */
export function sandboxValueFromSelection(
  selection: string
): SandboxRequest | undefined {
  switch (selection) {
    case SANDBOX_SELECTIONS.ON:
      return true;
    case SANDBOX_SELECTIONS.OFF:
      return false;
    case SANDBOX_SELECTIONS.NONE:
      return null;
    case SANDBOX_SELECTIONS.INHERIT:
    default:
      return undefined;
  }
}

/**
 * Resolve `sandbox` through its levels, most specific first (step → workflow →
 * `defaults.sandbox`). `null` (None) is a value and stops the walk; only
 * `undefined` inherits.
 */
export function resolveSandboxRequest(
  ...levels: (SandboxRequest | undefined)[]
): SandboxRequest | undefined {
  return levels.find((level) => level !== undefined);
}

/**
 * Whether `sandboxMode` has any effect: the mappers read it only under
 * `sandbox: true`. Off and None pass no mode at all.
 */
export function sandboxModeApplies(
  resolved: SandboxRequest | undefined
): boolean {
  return resolved === true;
}

/** Whether the workflow Sandbox mode control governs any currently authored value. */
export function workflowSandboxModeVisible(
  resolvedWorkflowSandbox: SandboxRequest | undefined,
  workflowSandboxMode: unknown,
  steps: readonly {
    type?: string;
    prompt?: string;
    sandbox?: SandboxRequest;
    sandboxMode?: unknown;
  }[]
): boolean {
  return (
    sandboxModeApplies(resolvedWorkflowSandbox) ||
    workflowSandboxMode !== undefined ||
    steps.some(
      (step) =>
        typeof step.prompt === "string" &&
        step.sandbox === true &&
        step.sandboxMode === undefined
    )
  );
}

/** Whether a value is an authored sandbox request (`true`, `false` or `null`). */
export function isSandboxRequest(value: unknown): value is SandboxRequest {
  return value === null || typeof value === "boolean";
}

/**
 * How strict `sandbox: true` is. `workspace-write` lets terminal commands
 * write the workspace; `read-only` lets them write none of it. Codex takes
 * these as its `-s` values; Claude gets them as sandbox write lists.
 */
export const SANDBOX_MODES = {
  WORKSPACE_WRITE: "workspace-write",
  READ_ONLY: "read-only",
} as const;
/** Known reasoning effort suggestions; adapters may support additional lowercase levels. */
export const REASONING_EFFORT_LEVELS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;
export type ReasoningEffortLevel = (typeof REASONING_EFFORT_LEVELS)[number];

/**
 * Labels for a None option that passes no flag so the harness's own default
 * applies, shared by the Model and Effort pickers. `SHORT` is for places
 * that wrap the label, such as `Inherit (…)`, chips and the footer picker.
 */
export const HARNESS_DEFAULT_NONE_LABELS = {
  OPTION: "None (harness default)",
  SHORT: "Harness default",
} as const;

/**
 * Labels for the Effort controls. `none` (a level: the model does not reason)
 * and None/null (ctrlyoke passes nothing, the harness decides) must never
 * read alike, hence "No reasoning" versus "None (harness default)".
 */
export const REASONING_EFFORT_UI_LABELS = {
  /** Matches the `reasoningEffort` property, as other field labels match theirs. */
  FIELD: "Reasoning Effort",
  INHERIT: "Inherit",
  /** The None option itself; `HARNESS_DEFAULT` is its short form. */
  NONE_OPTION: HARNESS_DEFAULT_NONE_LABELS.OPTION,
  HARNESS_DEFAULT: HARNESS_DEFAULT_NONE_LABELS.SHORT,
  NO_REASONING: "No reasoning",
  /** Marks a stored level the resolved model doesn't offer; it still displays and saves. */
  NOT_OFFERED: "not offered by this model",
} as const;
export const STEP_REASONING_EFFORT_LABELS = {
  /** The short prefix of a step's Details line ("effort high"), where space is tight. */
  EFFORT: "effort",
  ASKED: "asked",
  NOT_SENT: "not sent",
} as const;
export const REASONING_EFFORT_LABELS: Record<ReasoningEffortLevel, string> = {
  none: REASONING_EFFORT_UI_LABELS.NO_REASONING,
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
};
/**
 * Select values for the two choices that are not a level. They contain
 * underscores, which the schema's lowercase-token pattern excludes, so they
 * cannot collide with an authored level.
 */
export const REASONING_EFFORT_SELECTIONS = {
  INHERIT: "__inherit__",
  HARNESS_DEFAULT: "__harness_default__",
} as const;

/** Whether a value is an authored `reasoningEffort` (a lowercase token, or null for Harness default). */
export function isReasoningEffortValue(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && /^[a-z][a-z0-9-]*$/.test(value))
  );
}

/** Label for a level: the known label, else the token itself. */
export function reasoningEffortLabel(level: string): string {
  return (
    (REASONING_EFFORT_LABELS as Record<string, string | undefined>)[level] ??
    level
  );
}

/**
 * Select options for an Effort control: Inherit (when `inherited` is given,
 * naming what it resolves to), Harness default, then each known level. A
 * stored level outside the list is appended so it displays and survives.
 */
export function reasoningEffortSelectOptions(
  inherited: string | null | undefined,
  current?: string | null,
  offeredLevels: readonly string[] = REASONING_EFFORT_LEVELS,
  defaultLevel?: string,
  markNotOffered = false
): { value: string; label: string }[] {
  const levels: string[] = [...offeredLevels];
  const notOffered =
    typeof current === "string" && !levels.includes(current) ? current : null;
  if (notOffered !== null) levels.push(notOffered);
  return [
    ...(inherited === undefined
      ? []
      : [
          {
            value: REASONING_EFFORT_SELECTIONS.INHERIT,
            label: `${REASONING_EFFORT_UI_LABELS.INHERIT} (${
              inherited === null
                ? REASONING_EFFORT_UI_LABELS.HARNESS_DEFAULT
                : reasoningEffortLabel(inherited)
            })`,
          },
        ]),
    {
      value: REASONING_EFFORT_SELECTIONS.HARNESS_DEFAULT,
      // "None (harness default: Low)" when the model reports its default.
      label: defaultLevel
        ? `None (${REASONING_EFFORT_UI_LABELS.HARNESS_DEFAULT.toLowerCase()}: ${reasoningEffortLabel(defaultLevel)})`
        : REASONING_EFFORT_UI_LABELS.NONE_OPTION,
    },
    ...levels.map((level) => ({
      value: level,
      label:
        markNotOffered && level === notOffered
          ? `${reasoningEffortLabel(level)} (${REASONING_EFFORT_UI_LABELS.NOT_OFFERED})`
          : reasoningEffortLabel(level),
    })),
  ];
}

/** Select value for an authored `reasoningEffort` (undefined inherits, null is Harness default). */
export function reasoningEffortSelectionFromValue(
  value: string | null | undefined
): string {
  return value === undefined
    ? REASONING_EFFORT_SELECTIONS.INHERIT
    : value === null
      ? REASONING_EFFORT_SELECTIONS.HARNESS_DEFAULT
      : value;
}

/** Authored `reasoningEffort` for a select value; Inherit clears it. */
export function reasoningEffortValueFromSelection(
  selection: string
): string | null | undefined {
  return selection === REASONING_EFFORT_SELECTIONS.INHERIT
    ? undefined
    : selection === REASONING_EFFORT_SELECTIONS.HARNESS_DEFAULT
      ? null
      : selection;
}

export type SandboxMode = (typeof SANDBOX_MODES)[keyof typeof SANDBOX_MODES];
export const DEFAULT_SANDBOX_MODE: SandboxMode = SANDBOX_MODES.WORKSPACE_WRITE;
/** Narrowest first, for the workspace-settings approval gate. */
export const SANDBOX_MODE_ORDER = [
  SANDBOX_MODES.READ_ONLY,
  SANDBOX_MODES.WORKSPACE_WRITE,
] as const;
export const SANDBOX_MODE_LABELS: Record<SandboxMode, string> = {
  [SANDBOX_MODES.WORKSPACE_WRITE]: "Workspace write",
  [SANDBOX_MODES.READ_ONLY]: "Read-only",
};
export function isSandboxMode(value: unknown): value is SandboxMode {
  return (
    value === SANDBOX_MODES.WORKSPACE_WRITE || value === SANDBOX_MODES.READ_ONLY
  );
}

/** Mode choices for a workflow or step: Inherit (naming what it resolves to), then each mode. */
export function sandboxModeSelectOptions(inherited: SandboxMode | undefined): {
  value: string;
  label: string;
}[] {
  return [
    {
      value: SANDBOX_SELECTIONS.INHERIT,
      label: `${SANDBOX_UI_LABELS.INHERIT} (${SANDBOX_MODE_LABELS[inherited ?? DEFAULT_SANDBOX_MODE]})`,
    },
    ...Object.values(SANDBOX_MODES).map((mode) => ({
      value: mode,
      label: SANDBOX_MODE_LABELS[mode],
    })),
  ];
}

/** Select value for an authored `sandboxMode` (undefined inherits). */
export function sandboxModeSelectionFromValue(
  value: SandboxMode | undefined
): string {
  return value ?? SANDBOX_SELECTIONS.INHERIT;
}

/** Authored `sandboxMode` for a select value; Inherit clears it. */
export function sandboxModeValueFromSelection(
  selection: string
): SandboxMode | undefined {
  return isSandboxMode(selection) ? selection : undefined;
}
export type EffectiveSandboxKind =
  (typeof EFFECTIVE_SANDBOX_KINDS)[keyof typeof EFFECTIVE_SANDBOX_KINDS];

/** Dry Run / launch-log line for an effective sandbox, e.g. "Sandboxed: Codex workspace-write". */
export function effectiveSandboxLabel(
  kind: EffectiveSandboxKind,
  detail?: string
): string {
  const base =
    kind === EFFECTIVE_SANDBOX_KINDS.ON
      ? SANDBOX_UI_LABELS.SANDBOXED
      : kind === EFFECTIVE_SANDBOX_KINDS.OFF
        ? SANDBOX_UI_LABELS.NOT_SANDBOXED
        : SANDBOX_UI_LABELS.HARNESS_SETTING;
  return detail ? `${base}: ${detail}` : base;
}

export const SANDBOX_CAPABILITY_KEYS = {
  TERMINAL: "terminal",
} as const;

export const REASONING_CAPABILITY_KEYS = {
  EFFORT: "effort",
} as const;

export const PERMISSION_CAPABILITY_KEYS = {
  MODE: "mode",
  AUTO_MODE: "autoMode",
  ALLOWED_TOOLS: "allowedTools",
  DENIED_TOOLS: "deniedTools",
} as const;

export const PROMPT_INPUT_CAPABILITY_KEYS = {
  IMAGES: "images",
} as const;

export const HEADLESS_CONTROL_CAPABILITY_KEYS = {
  STEERING: "steering",
} as const;

export const HEADLESS_CONTROL_CAPABILITY_PATHS = {
  STEERING: `${CAPABILITY_DOMAINS.HEADLESS_CONTROL}.${HEADLESS_CONTROL_CAPABILITY_KEYS.STEERING}`,
} as const;

export const MCP_CAPABILITY_KEYS = {
  PER_SERVER_TOOL_FILTERING: "perServerToolFiltering",
} as const;

export const MCP_SECRET_CONFIG_MODES = {
  REFERENCE: "reference",
  SUBSTITUTE: "substitute",
} as const;

// ============================================================================
// HARNESS CONFIG KEYS - Shared keys in harness-owned JSON configuration
// ============================================================================
export const HARNESS_CONFIG_KEYS = {
  PERMISSION: "permission",
} as const;

// ============================================================================
// MCP TRANSPORTS - Remote MCP protocol values
// ============================================================================
export const MCP_TRANSPORTS = {
  STREAMABLE_HTTP: "streamable-http",
  SSE: "sse",
} as const;

export type McpTransport = (typeof MCP_TRANSPORTS)[keyof typeof MCP_TRANSPORTS];

/** Entry types and property names used by native MCP configuration formats. */
export const MCP_CONFIG_ENTRY_TYPES = {
  HTTP: "http",
  LOCAL: "local",
  REMOTE: "remote",
  STDIO: "stdio",
} as const;

export const MCP_CONFIG_KEYS = {
  COMMAND: "command",
  ENV: "env",
  HEADERS: "headers",
} as const;

/** Package registry identifiers used by the public MCP registry. */
export const MCP_REGISTRY_PACKAGE_TYPES = {
  NPM: "npm",
} as const;

export const COMPATIBILITY_DIAGNOSTIC_SEVERITIES = {
  INFO: "info",
  WARNING: "warning",
  ERROR: "error",
} as const;

/**
 * Diagnostic codes for prompt text: emitted while preparing references for
 * execution, and by the shared editor lint rules (`PromptDiagnosticRules`).
 */
export const PROMPT_DIAGNOSTIC_CODES = {
  LARGE_REFERENCE: "prompt.reference.implausibly-large",
  OVER_INLINE_CAP: "prompt.content.over-inline-cap",
  SOURCE_RUNTIME_DISCLOSURE: "prompt.reference.source-runtime-disclosure",
  UNKNOWN_SKILL_REFERENCE: "prompt.skill.unknown",
  UNKNOWN_SECRET_REFERENCE: "prompt.secret.unknown",
  UNRESOLVED_REFERENCE: "prompt.reference.unresolved",
  UNKNOWN_MCP_REFERENCE: "prompt.mcp.unknown",
  CONDITION_OUTPUT_UNAVAILABLE: "prompt.reference.condition-output-unavailable",
  SECRET_INTERPOLATION_IGNORED: "prompt.secret.interpolation-ignored",
  VARIABLE_SUBSTITUTION_IGNORED: "prompt.variable.substitution-ignored",
  VARIABLE_UNDEFINED: "prompt.variable.undefined",
  VARIABLE_PARTIAL_VALUE: "prompt.variable.partial-value",
  CTRLYOKE_MCP_MODE_SKILL: "prompt.mcp.skill-mode",
  EXPANSION_SUPPRESSED_IN_CODE: "prompt.reference.suppressed-in-code",
  PRIOR_CONTEXT_NO_PRIOR_STEPS: "prompt.prior-context.no-prior-steps",
  PRIOR_CONTEXT_COUNT_CAPPED: "prompt.prior-context.count-capped",
  PRIOR_CONTEXT_NO_FINAL_STEP: "prompt.prior-context.no-final-step",
  PRIOR_CONTEXT_STEP_MISSING: "prompt.prior-context.step-missing",
  PRIOR_CONTEXT_INVALID: "prompt.prior-context.invalid",
  CONDITION_NO_PRE_CONDITION: "prompt.condition.no-pre-condition",
  CONDITION_END_CONDITION_OUTSIDE_RETRY:
    "prompt.condition.end-condition-outside-retry",
  CONDITION_FIELD_UNKNOWN: "prompt.condition.field-unknown",
  HARNESS_SHELL_ESCAPE: "prompt.harness.shell-escape",
} as const;

/** Codes used by VS Code's YAML workflow schema diagnostics. */
export const WORKFLOW_SCHEMA_DIAGNOSTIC_CODES = {
  ERROR: "workflow.schema.error",
  WARNING: "workflow.schema.warning",
} as const;
export type WorkflowSchemaDiagnosticCode =
  (typeof WORKFLOW_SCHEMA_DIAGNOSTIC_CODES)[keyof typeof WORKFLOW_SCHEMA_DIAGNOSTIC_CODES];

export type PromptDiagnosticCode =
  (typeof PROMPT_DIAGNOSTIC_CODES)[keyof typeof PROMPT_DIAGNOSTIC_CODES];

const CONTEXT_RESOLUTION_DIAGNOSTIC_CODES = [
  PROMPT_DIAGNOSTIC_CODES.UNKNOWN_SKILL_REFERENCE,
  PROMPT_DIAGNOSTIC_CODES.UNKNOWN_SECRET_REFERENCE,
  PROMPT_DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE,
  PROMPT_DIAGNOSTIC_CODES.UNKNOWN_MCP_REFERENCE,
] as const satisfies readonly PromptDiagnosticCode[];

export type ContextResolutionDiagnosticCode =
  (typeof CONTEXT_RESOLUTION_DIAGNOSTIC_CODES)[number];

/** Whether a diagnostic represents a declared reference that failed to resolve. */
export function isContextResolutionDiagnostic(
  code: string
): code is ContextResolutionDiagnosticCode {
  return CONTEXT_RESOLUTION_DIAGNOSTIC_CODES.includes(
    code as ContextResolutionDiagnosticCode
  );
}

/** Format the diagnostics that block a step when strict context resolution is enabled. */
export function formatContextResolutionFailureMessage(
  diagnostics: readonly { readonly message: string }[]
): string {
  const count = diagnostics.length;
  return [
    `Step blocked by execution.contextResolutionFailure="fail" — ${count} reference${
      count === 1 ? "" : "s"
    } did not resolve:`,
    ...diagnostics.map((diagnostic) => `  • ${diagnostic.message}`),
  ].join("\n");
}

export const COMPATIBILITY_SOURCE_TIERS = {
  PROMPT: "prompt",
  WORKFLOW: "workflow",
  DEFAULTS: "defaults",
} as const;

/** Target selectors supported by `ctrlyoke validate`. */
export const CLI_VALIDATE_TARGET_KINDS = {
  HARNESS: "harness",
  ALL_INSTALLED_HARNESSES: "allInstalledHarnesses",
} as const;

export type CliValidateTargetKind =
  (typeof CLI_VALIDATE_TARGET_KINDS)[keyof typeof CLI_VALIDATE_TARGET_KINDS];

/** Optional CI policies for treating compatibility warnings as failures. */
export const CLI_VALIDATE_STRICT_POLICIES = {
  LOSSY: "lossy",
  UNVERIFIED: "unverified",
  ALL: "all",
} as const;

export const CLI_VALIDATE_ERROR_CODES = {
  WORKFLOW_NEWER_FORMAT: "workflow-newer-format",
  /** An enabled empty step or an inline workflow with no steps: it loads but cannot run. */
  UNFINISHED_STEPS: "unfinished-steps",
} as const;

export const USER_FEEDBACK_ACTIONS = {
  UPDATE_EXTENSION: "update-extension",
} as const;

export type CliValidateStrictPolicy =
  (typeof CLI_VALIDATE_STRICT_POLICIES)[keyof typeof CLI_VALIDATE_STRICT_POLICIES];

/** Shared dot-notation paths for settings consumed across the extension and webview. */
export const SETTING_PATHS = {
  STORAGE: "storage",
  UPDATES: "updates",
  UPDATES_CHECK_AUTOMATICALLY: "updates.checkAutomatically",
  LANGUAGE_SERVERS: "languageServers",
  LANGUAGE_SERVERS_IDLE_SHUTDOWN_MINUTES: "languageServers.idleShutdownMinutes",
  LANGUAGE_SERVERS_MAX_RUNNING: "languageServers.maxRunning",
  LANGUAGE_SERVERS_START_ON_LAUNCH: "languageServers.startOnLaunch",
  WORKTREES: "worktrees",
  COORDINATION: "coordination",
  STORAGE_RUN_HISTORY_LOCATION: "storage.runHistoryLocation",
  PERMISSIONS_TRUSTED_EXTERNAL_ROOTS: "permissions.trustedExternalRoots",
  EXECUTION_CONTEXT_RESOLUTION_FAILURE: "execution.contextResolutionFailure",
  UI_SHOW_COST_ESTIMATES: "ui.showCostEstimates",
  SPELLING: "spelling",
  SPELLING_ENABLED: "spelling.enabled",
  SPELLING_WORDS: "spelling.words",
  SERVER_AUTO_START: "server.autoStart",
  SERVER_PORT: "server.port",
  SERVER_FALLBACK_PORTS: "server.fallbackPorts",
  SERVER_BIND_ADDRESS: "server.bindAddress",
  SERVER_TLS_CERT_PATH: "server.tls.certPath",
  SERVER_TLS_KEY_PATH: "server.tls.keyPath",
  SERVER_THEME: "server.theme",
  SERVER_PUBLIC_HOSTNAME: "server.publicHostname",
  SERVER_TLS_ENABLED: "server.tls.enabled",
  COMMIT_SYSTEM_PROMPT: "commit.systemPrompt",
  STATUS_LINE: "statusLine",
  STATUS_LINE_USE_DIFFERENT_FORMAT_PER_HARNESS:
    "statusLine.useDifferentFormatPerHarness",
  STATUS_LINE_SHARED_FORMAT: "statusLine.sharedFormat",
  STATUS_LINE_CLAUDE_ENABLED: "statusLine.byHarness.claude-cli.enabled",
  STATUS_LINE_CLAUDE_CUSTOM_COMMAND:
    "statusLine.byHarness.claude-cli.customCommand",
  STATUS_LINE_CLAUDE_USE_CTRLYOKE_STYLE:
    "statusLine.byHarness.claude-cli.useCtrlyokeStyle",
  STATUS_LINE_CLAUDE_FORMAT: "statusLine.byHarness.claude-cli.format",
  STATUS_LINE_ANTIGRAVITY_ENABLED:
    "statusLine.byHarness.antigravity-cli.enabled",
  STATUS_LINE_ANTIGRAVITY_CUSTOM_COMMAND:
    "statusLine.byHarness.antigravity-cli.customCommand",
  STATUS_LINE_ANTIGRAVITY_USE_CTRLYOKE_STYLE:
    "statusLine.byHarness.antigravity-cli.useCtrlyokeStyle",
  STATUS_LINE_ANTIGRAVITY_FORMAT: "statusLine.byHarness.antigravity-cli.format",
  STATUS_LINE_COPILOT_ENABLED: "statusLine.byHarness.copilot-cli.enabled",
  STATUS_LINE_COPILOT_CUSTOM_COMMAND:
    "statusLine.byHarness.copilot-cli.customCommand",
  STATUS_LINE_COPILOT_USE_CTRLYOKE_STYLE:
    "statusLine.byHarness.copilot-cli.useCtrlyokeStyle",
  STATUS_LINE_COPILOT_FORMAT: "statusLine.byHarness.copilot-cli.format",
  STATUS_LINE_QWEN_ENABLED: "statusLine.byHarness.qwen-cli.enabled",
  STATUS_LINE_QWEN_CUSTOM_COMMAND:
    "statusLine.byHarness.qwen-cli.customCommand",
  STATUS_LINE_QWEN_USE_CTRLYOKE_STYLE:
    "statusLine.byHarness.qwen-cli.useCtrlyokeStyle",
  STATUS_LINE_QWEN_FORMAT: "statusLine.byHarness.qwen-cli.format",
  EXECUTION_SCRIPT_TIMEOUT_SEC: "execution.scriptTimeoutSec",
  EXECUTION_MAX_PROMPT_TIMEOUT_SEC: "execution.maxPromptTimeoutSec",
  QUEUE_MAX_WORKFLOW_EXECUTION_TIME_SEC: "queue.maxWorkflowExecutionTimeSec",
  EXECUTION_CTRLYOKE_MCP_MODE: "execution.ctrlyokeMcpMode",
  DIAGNOSTICS_VERBOSE_LOGGING: "diagnostics.verboseLogging",
  DIAGNOSTICS_LOG_RAW_CLI_OUTPUT: "diagnostics.logRawCliOutput",
  USAGE_TRACKING_ENABLED: "usageTracking.enabled",
  USAGE_TRACKING_PERCENT_DIRECTION: "usageTracking.percentDirection",
  MODEL_PRICING: "modelPricing",
  TERMINAL_SHELL_EXECUTABLE: "terminal.shellExecutable",
  DEFAULTS_ADDITIONAL_ARGS: "defaults.additionalArgs",
  DEFAULTS_HOOKS: "defaults.hooks",
  DEFAULTS_MCP_SERVERS: "defaults.mcpServers",
  CONDITION_PRESETS: "conditionPresets",
  STEP_PRESETS: "stepPresets",
  WORKTREE_PRESETS: "worktreePresets",
  DEFAULTS_WORKTREE_PRESETS: "defaults.worktreePresets",
  DEFAULTS_STEP_PRESETS: "defaults.stepPresets",
  DEFAULTS_CONDITIONS: "defaults.conditions",
  DEFAULTS_END_CONDITION: "defaults.endCondition",
  DEFAULTS_PRE_CONDITION: "defaults.preCondition",
  DEFAULTS_TOOL_PERMISSIONS: "defaults.toolPermissions",
  DEFAULTS_TOOL_PERMISSIONS_HEADLESS_APPROVALS:
    "defaults.toolPermissions.headlessApprovals",
  DEFAULTS_TOOL_PERMISSIONS_HEADLESS_APPROVAL_TIMEOUT_SEC:
    "defaults.toolPermissions.headlessApprovalTimeoutSec",
  DEFAULTS_SANDBOX: "defaults.sandbox",
  DEFAULTS_SANDBOX_MODE: "defaults.sandboxMode",
  DEFAULTS_TRUSTED_EXTERNAL_ROOTS: "defaults.trustedExternalRoots",
  DEFAULTS_REASONING_EFFORTS: "defaults.reasoningEfforts",
  DEFAULTS_WORKTREE: "defaults.worktree",
} as const;

/** Server settings whose workspace-file values require explicit trust. */
export const SERVER_SENSITIVE_SETTING_PATHS = [
  SETTING_PATHS.SERVER_AUTO_START,
  SETTING_PATHS.SERVER_BIND_ADDRESS,
  SETTING_PATHS.SERVER_PUBLIC_HOSTNAME,
  SETTING_PATHS.SERVER_TLS_ENABLED,
  SETTING_PATHS.SERVER_TLS_CERT_PATH,
  SETTING_PATHS.SERVER_TLS_KEY_PATH,
] as const;

/** Status values emitted by the managed language-server backend. */
export const LANGUAGE_SERVER_STATUSES = {
  RUNNING: "running",
  STARTING: "starting",
  IDLE: "idle",
  STOPPED: "stopped",
  NOT_INSTALLED: "not installed",
  LIMIT_REACHED: "limit reached",
  NEEDS_APPROVAL: "needs approval",
  CRASHED: "crashed",
} as const;

/** Install recipe kinds for curated language server catalog entries. */
export const LANGUAGE_SERVER_INSTALL_KINDS = {
  NPM: "npm",
  COMMAND: "command",
} as const;

export const LANGUAGE_SERVER_SELECTIONS = {
  AUTOMATIC: "auto",
  OFF: "off",
} as const;

/** Normalized format discriminants consumed by local LSP config discovery. */
export const LSP_DISCOVERY_FORMATS = {
  QWEN: "qwen",
  CLAUDE_PLUGIN: "claude-plugin",
  COPILOT: "copilot",
  OPENCODE: "opencode",
  CCLSP: "cclsp",
} as const;

export const LSP_DISCOVERY_SOURCES = {
  QWEN_CODE: "qwen-code",
  CLAUDE_CODE_PLUGIN: "claude-code-plugin",
  COPILOT_CLI: "copilot-cli",
  COPILOT_CLI_USER: "copilot-cli-user",
  OPENCODE: "opencode",
  OPENCODE_USER: "opencode-user",
  CCLSP: "cclsp",
} as const;
export type LanguageServerInstallKind =
  (typeof LANGUAGE_SERVER_INSTALL_KINDS)[keyof typeof LANGUAGE_SERVER_INSTALL_KINDS];

/**
 * Pseudo setting path under which workspace MCP registry entries are
 * recorded in the workspace-settings trust store. The registry is its own
 * file, not a setting, but a stdio entry there names a command exactly like
 * `defaults.mcpServers` does.
 */
export const WORKSPACE_MCP_REGISTRY_TRUST_PATH = "mcpRegistry";

// ============================================================================
// HARNESS INFO - Display names and labels per harness
// ============================================================================
export const HARNESS_INFO = {
  [HARNESS_IDS.COPILOT_CLI]: { name: "Copilot CLI", shortName: "Copilot CLI" },
  [HARNESS_IDS.CLAUDE_CLI]: { name: "Claude Code", shortName: "Claude Code" },
  [HARNESS_IDS.CODEX_CLI]: { name: "Codex", shortName: "Codex" },
  [HARNESS_IDS.OPENCODE_CLI]: { name: "OpenCode", shortName: "OpenCode" },
  [HARNESS_IDS.QWEN_CLI]: { name: "Qwen Code", shortName: "Qwen Code" },
  [HARNESS_IDS.ANTIGRAVITY_CLI]: {
    name: "Antigravity CLI",
    shortName: "Antigravity",
  },
} as const;

function harnessInfoFor(
  harnessId: string
): (typeof HARNESS_INFO)[HarnessId] | undefined {
  return Object.prototype.hasOwnProperty.call(HARNESS_INFO, harnessId)
    ? HARNESS_INFO[harnessId as HarnessId]
    : undefined;
}

/** User-facing harness name; unknown or future ids are returned unchanged. */
export function getHarnessDisplayName(harnessId: string): string {
  return harnessInfoFor(harnessId)?.name ?? harnessId;
}

/** Compact harness name for tight layouts; unknown ids are returned unchanged. */
export function getHarnessShortName(harnessId: string): string {
  return harnessInfoFor(harnessId)?.shortName ?? harnessId;
}

/** Theme-aware colors for the workspace harness-share bar. */
export const HARNESS_CHART_COLORS: Record<HarnessId, string> = {
  [HARNESS_IDS.COPILOT_CLI]: "var(--vscode-charts-blue, #59a4f9)",
  [HARNESS_IDS.CLAUDE_CLI]: "var(--vscode-charts-orange, #d18616)",
  [HARNESS_IDS.CODEX_CLI]: "var(--vscode-charts-red, #f14c4c)",
  [HARNESS_IDS.OPENCODE_CLI]: "var(--vscode-charts-yellow, #d19a66)",
  [HARNESS_IDS.QWEN_CLI]: "var(--vscode-charts-purple, #b180d7)",
  [HARNESS_IDS.ANTIGRAVITY_CLI]: "var(--vscode-charts-green, #89d185)",
};

/** Modes controlling how workflow steps receive identity colors. */
export const STEP_COLOR_MODES = {
  NONE: "none",
  HARNESS: "harness",
  UNIQUE: "unique",
} as const;

export type StepColorMode =
  (typeof STEP_COLOR_MODES)[keyof typeof STEP_COLOR_MODES];

/**
 * `ui.accessibility.outputAnnouncements`: what the dashboard's screen-reader
 * live region says about a run. `completions` covers step transitions,
 * questions, waiting-for-input and each turn's final text; `streaming` also
 * reads paragraphs of the response as they arrive.
 */
export const OUTPUT_ANNOUNCEMENT_MODES = {
  NONE: "none",
  COMPLETIONS: "completions",
  STREAMING: "streaming",
} as const;

export type OutputAnnouncementMode =
  (typeof OUTPUT_ANNOUNCEMENT_MODES)[keyof typeof OUTPUT_ANNOUNCEMENT_MODES];

/** `ui.confirmRerunOperations`: which workflows ask before Re-run starts a new run. */
export const RERUN_CONFIRMATION_MODES = {
  ALWAYS: "always",
  EXCEPT_FAVORITES: "exceptFavorites",
  NEVER: "never",
} as const;

export type RerunConfirmationMode =
  (typeof RERUN_CONFIRMATION_MODES)[keyof typeof RERUN_CONFIRMATION_MODES];

export function isRerunConfirmationMode(
  value: unknown
): value is RerunConfirmationMode {
  return Object.values(RERUN_CONFIRMATION_MODES).includes(
    value as RerunConfirmationMode
  );
}

/** Whether Re-run should ask first for a workflow under the given mode. */
export function shouldConfirmRerun(
  mode: RerunConfirmationMode,
  isFavorite: boolean
): boolean {
  return (
    mode === RERUN_CONFIRMATION_MODES.ALWAYS ||
    (mode === RERUN_CONFIRMATION_MODES.EXCEPT_FAVORITES && !isFavorite)
  );
}

/**
 * `ui.editorFontSize` value that keeps prompt and code editors at the host
 * editor's font size: VS Code's in the panel, the theme's 14px in a browser.
 */
export const EDITOR_FONT_SIZE_VSCODE = "vscode";

/** `ui.editorFontSize`: a size in pixels, or follow the host editor. */
export type EditorFontSize = number | typeof EDITOR_FONT_SIZE_VSCODE;

/** Neutral identity color for script steps, which have no harness. */
export const SCRIPT_STEP_DEFAULT_COLOR = "var(--vscode-charts-gray, #808080)";

/** Generated by scripts/generate-step-palette.mjs. */
export const STEP_COLOR_PALETTES = {
  rainbow: {
    dark: [
      "#ff8fb4",
      "#ff996a",
      "#dfb100",
      "#82d04f",
      "#00d4bb",
      "#00cafe",
      "#9cb4ff",
      "#df94ff",
      "#ffc7ca",
      "#ffcca3",
      "#eadd24",
      "#72f896",
      "#00f6f6",
      "#b1deff",
      "#d3d3ff",
      "#ffbff8",
      "#ffdbd5",
      "#ffdfb4",
      "#d6f55b",
      "#8effd0",
      "#acf2ff",
      "#d4e6ff",
      "#e9deff",
      "#ffd8ec",
    ],
    light: [
      "#c93f76",
      "#c65100",
      "#967600",
      "#498f00",
      "#008e7d",
      "#0087ab",
      "#526ee3",
      "#a151c2",
      "#c0304c",
      "#a25900",
      "#797200",
      "#00853c",
      "#007f7f",
      "#0076af",
      "#6857d1",
      "#a53d9f",
      "#ac1c0f",
      "#7e5400",
      "#566600",
      "#006f4f",
      "#006a77",
      "#005bb4",
      "#6f3bb2",
      "#9d1f74",
    ],
  },
} as const;

// ============================================================================
// HOOK EVENT - Logical hook event names and metadata
// ============================================================================

export const HOOK_EVENT_NAMES = {
  STOP: "stop",
  SESSION_START: "sessionStart",
  PRE_TOOL_USE: "preToolUse",
  POST_TOOL_USE: "postToolUse",
  USER_PROMPT_SUBMIT: "userPromptSubmit",
  PERMISSION_REQUEST: "permissionRequest",
  NOTIFICATION: "notification",
  ERROR: "error",
} as const;

/** Exact provider payload event names used by notification monitors. */
export const NOTIFICATION_HOOK_EVENTS = {
  STOP: "Stop",
} as const;

/**
 * Logical hook event names — mapped to CLI-specific event names at inject time.
 *
 * | Logical name        | Claude/Qwen      | Copilot CLI         | Antigravity CLI | Codex             | OpenCode                |
 * |---------------------|------------------|---------------------|------------------|-------------------|-------------------------|
 * | "stop"              | Stop             | agentStop           | Stop             | Stop              | session.status { idle } |
 * | "sessionStart"      | SessionStart     | sessionStart        | PreInvocation    | SessionStart      | session.created         |
 * | "preToolUse"        | PreToolUse       | preToolUse          | PreToolUse       | PreToolUse        | tool.execute.before     |
 * | "postToolUse"       | PostToolUse      | postToolUse         | PostToolUse      | PostToolUse       | tool.execute.after      |
 * | "userPromptSubmit"  | UserPromptSubmit | userPromptSubmitted | n/a              | UserPromptSubmit  | session.status { busy } |
 * | "permissionRequest" | PermissionRequest| permissionRequest   | n/a              | PermissionRequest | permission.asked        |
 * | "notification"      | Notification     | notification        | n/a              | n/a               | n/a                     |
 * | "error"            | StopFailure      | errorOccurred     | n/a              | n/a               | session.error           |
 */
export type HookEvent =
  (typeof HOOK_EVENT_NAMES)[keyof typeof HOOK_EVENT_NAMES];

/** Semantic notification events derived from harness-specific native hooks. */
export const DERIVED_NOTIFICATION_EVENTS = {
  AWAITING_INPUT: "awaitingInput",
} as const;

export type DerivedNotificationEvent =
  (typeof DERIVED_NOTIFICATION_EVENTS)[keyof typeof DERIVED_NOTIFICATION_EVENTS];

export interface HookEventMetadata {
  event: HookEvent;
  description: string;
}

export const HOOK_EVENT_ORDER: HookEvent[] = [
  HOOK_EVENT_NAMES.STOP,
  HOOK_EVENT_NAMES.SESSION_START,
  HOOK_EVENT_NAMES.PRE_TOOL_USE,
  HOOK_EVENT_NAMES.POST_TOOL_USE,
  HOOK_EVENT_NAMES.USER_PROMPT_SUBMIT,
  HOOK_EVENT_NAMES.PERMISSION_REQUEST,
  HOOK_EVENT_NAMES.NOTIFICATION,
  HOOK_EVENT_NAMES.ERROR,
];

export const HOOK_EVENT_METADATA: HookEventMetadata[] = [
  {
    event: HOOK_EVENT_NAMES.STOP,
    description: "Fires when the AI agent finishes responding.",
  },
  {
    event: HOOK_EVENT_NAMES.SESSION_START,
    description: "Fires when a new AI session is created.",
  },
  {
    event: HOOK_EVENT_NAMES.PRE_TOOL_USE,
    description: "Fires before the AI invokes a tool.",
  },
  {
    event: HOOK_EVENT_NAMES.POST_TOOL_USE,
    description: "Fires after the AI receives the result of a tool call.",
  },
  {
    event: HOOK_EVENT_NAMES.USER_PROMPT_SUBMIT,
    description: "Fires when a user prompt is submitted to the AI.",
  },
  {
    event: HOOK_EVENT_NAMES.PERMISSION_REQUEST,
    description: "Fires when the AI requests permission to perform an action.",
  },
  {
    event: HOOK_EVENT_NAMES.NOTIFICATION,
    description:
      "Fires when the harness displays a notification, including prompts that may require user input.",
  },
  {
    event: HOOK_EVENT_NAMES.ERROR,
    description: "Fires when the harness reports a session-level error.",
  },
];

// ============================================================================
// EXECUTION MODES - Execution environment for CLI commands
// ============================================================================
// ============================================================================
// WORKTREE MODES - Workflow execution checkout selection
// ============================================================================
export const WORKTREE_MODES = {
  MANAGED: "managed",
  NAMED: "named",
} as const;

export const WORKTREE_IDENTITY_KINDS = {
  MANAGED: "managed",
  NAMED: "named",
} as const;

export type WorktreeIdentityKind =
  (typeof WORKTREE_IDENTITY_KINDS)[keyof typeof WORKTREE_IDENTITY_KINDS];

export type WorktreeMode = (typeof WORKTREE_MODES)[keyof typeof WORKTREE_MODES];

/**
 * Where a sub-workflow child runs, from its own `worktree` key (the D4
 * table): absent inherits the parent's execution root, `false` runs in the
 * workspace's main checkout, and the object forms create a worktree.
 */
export const SUB_WORKFLOW_WORKTREE_PLACEMENTS = {
  INHERITED: "inherited",
  MAIN_CHECKOUT: "mainCheckout",
  MANAGED: "managed",
  NAMED: "named",
} as const;

export type SubWorkflowWorktreePlacement =
  (typeof SUB_WORKFLOW_WORKTREE_PLACEMENTS)[keyof typeof SUB_WORKFLOW_WORKTREE_PLACEMENTS];

/** Whether a named worktree `directory` value is a path or a bare name. */
export const WORKTREE_DIRECTORY_VALUE_KINDS = {
  PATH: "path",
  NAME: "name",
} as const;

/** What `resolveWorktreeDirectory` found: a registered worktree or a path to create. */
export const WORKTREE_DIRECTORY_KINDS = {
  EXISTING: "existing",
  PLANNED: "planned",
} as const;

/**
 * Where a worktree root came from: the user's `worktrees.root` setting, the
 * `<repository>.worktrees` sibling default, or the per-repository central
 * fallback. Only an explicit root is shared by every repository.
 */
export const WORKTREE_ROOT_TIERS = {
  EXPLICIT: "explicit",
  SIBLING: "sibling",
  FALLBACK: "fallback",
} as const;

export type WorktreeRootTier =
  (typeof WORKTREE_ROOT_TIERS)[keyof typeof WORKTREE_ROOT_TIERS];

/** The named-worktree `directory` field, which is omitted rather than stored empty. */
export const WORKTREE_DIRECTORY_FIELD = "directory";

export const WORKTREE_COMPARISON_KINDS = {
  LOCAL: "local",
  PR: "pr",
} as const;

export const WORKTREE_LIFECYCLE_OWNERS = {
  CTRLYOKE: "ctrlyoke",
  USER: "user",
} as const;

export type WorktreeLifecycleOwner =
  (typeof WORKTREE_LIFECYCLE_OWNERS)[keyof typeof WORKTREE_LIFECYCLE_OWNERS];

export const WORKTREE_LIFECYCLE_STATES = {
  PROVISIONING: "provisioning",
  READY: "ready",
  FINALIZING: "finalizing",
  SETTLED: "settled",
  BLOCKED: "blocked",
  ORPHANED: "orphaned",
} as const;

/**
 * Display-only worktree management states used by the settings UI. These are
 * intentionally separate from the orchestration lifecycle/state contracts.
 */
export const WORKTREE_UI_STATUSES = {
  BRANCH_PRESENT: "present",
  DIRECTORY_REMOVED: "removed",
} as const;

/** Merge readiness of a worktree's branch against the source checkout's branch. */
export const WORKTREE_MERGE_READINESS = {
  CONFLICTED: "conflicted",
  UNCOMMITTED: "uncommitted",
  READY: "ready",
  BEHIND: "behind",
  UP_TO_DATE: "upToDate",
  UNPUSHED: "unpushed",
  PUSHED: "pushed",
  UPSTREAM_GONE: "upstreamGone",
} as const;

export type WorktreeMergeReadiness =
  (typeof WORKTREE_MERGE_READINESS)[keyof typeof WORKTREE_MERGE_READINESS];

export type WorktreeLifecycleState =
  (typeof WORKTREE_LIFECYCLE_STATES)[keyof typeof WORKTREE_LIFECYCLE_STATES];

// ============================================================================
// WORKTREE EDIT KINDS - Lineage preparation and start-position edit kinds
// ============================================================================
export const WORKTREE_EDIT_KINDS = {
  DRAFT: "draft",
  REWIND: "rewind",
} as const;

export type WorktreeEditKind =
  (typeof WORKTREE_EDIT_KINDS)[keyof typeof WORKTREE_EDIT_KINDS];

export const WORKTREE_POSITION_DIRECTIONS = {
  REWIND: WORKTREE_EDIT_KINDS.REWIND,
  FORWARD: "forward",
} as const;

export type WorktreePositionDirection =
  (typeof WORKTREE_POSITION_DIRECTIONS)[keyof typeof WORKTREE_POSITION_DIRECTIONS];

// ============================================================================
// WORKTREE RUNTIME STATES - Persisted managed/named checkout lifecycle values
// ============================================================================
export const WORKTREE_DIRECTORY_STATES = {
  PRESENT: "present",
  REMOVED: "removed",
  MISSING: "missing",
  REMOVE_FAILED: "remove-failed",
} as const;

export type WorktreeDirectoryState =
  (typeof WORKTREE_DIRECTORY_STATES)[keyof typeof WORKTREE_DIRECTORY_STATES];

export const WORKTREE_DIRECTORY_OUTCOMES = {
  REMOVED: WORKTREE_DIRECTORY_STATES.REMOVED,
  KEPT: "kept",
  REMOVE_FAILED: "remove-failed",
} as const;

export type WorktreeDirectoryOutcome =
  (typeof WORKTREE_DIRECTORY_OUTCOMES)[keyof typeof WORKTREE_DIRECTORY_OUTCOMES];

export const WORKTREE_BRANCH_STATES = {
  PRESENT: "present",
  DELETED: "deleted",
  MISSING: "missing",
} as const;

export type WorktreeBranchState =
  (typeof WORKTREE_BRANCH_STATES)[keyof typeof WORKTREE_BRANCH_STATES];

export const WORKTREE_SETUP_OUTCOMES = {
  PENDING: "pending",
  RUNNING: "running",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
} as const;

export type WorktreeSetupOutcome =
  (typeof WORKTREE_SETUP_OUTCOMES)[keyof typeof WORKTREE_SETUP_OUTCOMES];

export const WORKTREE_LANDING_OUTCOMES = {
  LANDED: "landed",
  NO_CHANGES: "no-changes",
  BLOCKED: "blocked",
} as const;

export type WorktreeLandingOutcome =
  (typeof WORKTREE_LANDING_OUTCOMES)[keyof typeof WORKTREE_LANDING_OUTCOMES];

/** Which tier supplied a resolved worktree config: the workflow itself, or a settings default. */
export const WORKTREE_CONFIG_ORIGINS = {
  AUTHORED: "authored",
  DEFAULT: "default",
} as const;

export type WorktreeConfigOrigin =
  (typeof WORKTREE_CONFIG_ORIGINS)[keyof typeof WORKTREE_CONFIG_ORIGINS];

export const WORKTREE_RECOVERY_OUTCOMES = {
  LANDED: WORKTREE_LANDING_OUTCOMES.LANDED,
  NO_CHANGES: WORKTREE_LANDING_OUTCOMES.NO_CHANGES,
  ORPHANED: "orphaned",
} as const;

export type WorktreeRecoveryOutcome =
  (typeof WORKTREE_RECOVERY_OUTCOMES)[keyof typeof WORKTREE_RECOVERY_OUTCOMES];

export const WORKTREE_MERGE_OUTCOMES = {
  FAST_FORWARD: "fast-forward",
  MERGE_COMMIT: "merge-commit",
  CONFLICT: "conflict",
  BLOCKED: "blocked",
  ABORT_FAILED: "abort-failed",
} as const;

export type WorktreeMergeOutcome =
  (typeof WORKTREE_MERGE_OUTCOMES)[keyof typeof WORKTREE_MERGE_OUTCOMES];

/**
 * Why an execution lease is held, when it is not ordinary editing. A merge
 * lease is an `exclusive-worktree` lease held only for the merge guard and
 * `git merge` into a checkout, so a sibling lane's merge can wait it out.
 */
export const EXECUTION_LEASE_PURPOSES = {
  MERGE: "merge",
} as const;

export type ExecutionLeasePurpose =
  (typeof EXECUTION_LEASE_PURPOSES)[keyof typeof EXECUTION_LEASE_PURPOSES];

/**
 * How long a sub-workflow lane's `merge: true` waits for a sibling lane's
 * merge lease on the same checkout before ending `blocked` (D4d).
 */
export const WORKTREE_MERGE_LEASE_WAIT_MS = 120_000;

// ============================================================================
// WORKFLOW VIEW ADDRESS KIND - Discriminant for WorkflowViewAddress
// ============================================================================
export const WORKFLOW_VIEW_ADDRESS_KIND = {
  DRAFT: "draft",
  RUN: "run",
  /** An in-memory per-client projection of one inline definition (never a lineage on disk). */
  INLINE: "inline",
} as const;

/** Refusal for a definition mutation addressed to an inline projection that does not support it yet. */
export const INLINE_PROJECTION_NOT_AVAILABLE =
  "Editing an inline workflow is not available yet";

/** Why an inline-projection edit was not committed to its parent (`INLINE_PROJECTION_COMMIT_FAILED`). */
export const INLINE_PROJECTION_COMMIT_FAILURE_REASONS = {
  /** The parent's definition moved past the revision the edit was based on. */
  REVISION_CONFLICT: "revisionConflict",
  /** The wrapper step has started, so its inline definition is no longer editable. */
  WRAPPER_STARTED: "wrapperStarted",
  /** The path no longer names an inline workflow step in the parent. */
  WRAPPER_LOST: "wrapperLost",
  /** Any other refusal of the parent write. */
  WRITE_FAILED: "writeFailed",
} as const;
export type InlineProjectionCommitFailureReason =
  (typeof INLINE_PROJECTION_COMMIT_FAILURE_REASONS)[keyof typeof INLINE_PROJECTION_COMMIT_FAILURE_REASONS];

/** Why an inline workflow's Test run (I4) was refused before anything was launched. */
export const INLINE_TEST_RUN_REFUSAL_REASONS = {
  /** The frame's wrapper is not in the parent yet (its path holds a pending segment). */
  UNCOMMITTED: "uncommitted",
  /** The caller's revision is not the base's current one: a commit failed or is in flight. */
  STALE_REVISION: "staleRevision",
  /** The path no longer names an inline workflow step in the parent. */
  WRAPPER_MISSING: "wrapperMissing",
  /** The parent could not be read, or is itself a test lineage. */
  BASE_UNAVAILABLE: "baseUnavailable",
  /** A live or paused Test run of the same path still owns its lineage. */
  ALREADY_RUNNING: "alreadyRunning",
  /** The branch or ref the test's worktree would start from does not resolve. */
  BASE_UNRESOLVABLE: "baseUnresolvable",
  /** The test would run in the workspace checkout and that was not confirmed. */
  CHECKOUT_NOT_CONFIRMED: "checkoutNotConfirmed",
  /** The message did not name the open inline workflow, or the launch itself failed. */
  FAILED: "failed",
} as const;
export type InlineTestRunRefusalReason =
  (typeof INLINE_TEST_RUN_REFUSAL_REASONS)[keyof typeof INLINE_TEST_RUN_REFUSAL_REASONS];

/** Placement of an inline workflow Test run. */
export const TEST_RUN_PLACEMENT_KINDS = {
  ISOLATED: "isolated",
  WORKSPACE: "workspace",
  UNRESOLVABLE: "unresolvable",
} as const;
export type TestRunPlacementKind =
  (typeof TEST_RUN_PLACEMENT_KINDS)[keyof typeof TEST_RUN_PLACEMENT_KINDS];

/** The answer to `RUN_INLINE_TEST` (`INLINE_TEST_RUN_RESULT.status`). */
export const INLINE_TEST_RUN_RESULT_STATUSES = {
  /** The Test run started. */
  LAUNCHED: "launched",
  /** Nothing was launched; `reason` says why (`INLINE_TEST_RUN_REFUSAL_REASONS`). */
  REFUSED: "refused",
  /**
   * Nothing was launched yet: the user must confirm something first. Send
   * `RUN_INLINE_TEST` again with the matching acknowledgement set.
   */
  NEEDS_CONFIRMATION: "needsConfirmation",
} as const;
export type InlineTestRunResultStatus =
  (typeof INLINE_TEST_RUN_RESULT_STATUSES)[keyof typeof INLINE_TEST_RUN_RESULT_STATUSES];

/** What a Test run asks the user to confirm before it launches. */
export const INLINE_TEST_RUN_CONFIRMATION_KINDS = {
  /** Steps read the parent's output, which a Test run does not have. */
  PARENT_OUTPUT_READS: "parentOutputReads",
  /** The test would run in the workspace checkout (I11). */
  WORKSPACE_CHECKOUT: "workspaceCheckout",
} as const;
export type InlineTestRunConfirmationKind =
  (typeof INLINE_TEST_RUN_CONFIRMATION_KINDS)[keyof typeof INLINE_TEST_RUN_CONFIRMATION_KINDS];

/** Why a client's inline-projection stack is read-only (`INLINE_PROJECTION_VIEW.readOnly`). */
export const INLINE_PROJECTION_READ_ONLY_REASONS = {
  /** The level-1 wrapper step has started in its parent run. */
  STEP_STARTED: "stepStarted",
  /** The wrapper failed or was skipped before its child run was launched. */
  ENDED_BEFORE_CHILD_RUN: "endedBeforeChildRun",
} as const;
export type InlineProjectionReadOnlyReason =
  (typeof INLINE_PROJECTION_READ_ONLY_REASONS)[keyof typeof INLINE_PROJECTION_READ_ONLY_REASONS];

/** The banner text for each {@link INLINE_PROJECTION_READ_ONLY_REASONS} value. */
export const INLINE_PROJECTION_READ_ONLY_MESSAGES: Record<
  InlineProjectionReadOnlyReason,
  string
> = {
  [INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED]:
    "This step has started in its parent run, so its inline workflow can no longer be edited here.",
  [INLINE_PROJECTION_READ_ONLY_REASONS.ENDED_BEFORE_CHILD_RUN]:
    "This step ended before its child run started, so its inline workflow can no longer be edited here.",
};

/**
 * Refusal for a name or settings change in a run-mode frame (Q3): a joined
 * child's steps are editable, its workflow name and properties are not.
 */
export const INLINE_RUN_VIEW_PROPERTIES_READ_ONLY_MESSAGE =
  "A sub-workflow run's name and settings can't be changed here; use Edit in a new run to change them.";

/**
 * Refusal for presets destined for the workflow containing a joined child's
 * run-mode frame: the frame edits the child run itself, and its `worktree`
 * (what those presets are for) is fixed once it starts, so nothing may be
 * copied into the containing workflow on its behalf.
 */
export const INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE =
  "Presets can't be copied into the workflow that contains a running sub-workflow. Use Edit in a new run to change that workflow.";

/** Why re-resolution closed some of a client's inline-projection frames (`INLINE_PROJECTION_VIEW.notice`). */
export const INLINE_PROJECTION_NOTICES = {
  /** The base draft or run was deleted or moved to Recently deleted. */
  BASE_REMOVED:
    "The workflow this inline workflow belongs to was deleted, so it was closed.",
  /** A path segment no longer names an inline workflow step. */
  WRAPPER_REMOVED:
    "An inline workflow you had open is no longer a step of its parent, so it was closed.",
  /** Another client inserted, removed or reordered steps ahead of an open inline workflow. */
  WRAPPER_MOVED:
    "The steps around an inline workflow you had open were rearranged, so it was closed.",
} as const;

/** The banner text for each {@link INLINE_PROJECTION_COMMIT_FAILURE_REASONS} value. */
export const INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES: Record<
  InlineProjectionCommitFailureReason,
  string
> = {
  [INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT]:
    "The parent workflow changed, so this edit was not saved. Your input is still in the field; apply it again if you still want it.",
  [INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED]:
    "This step has started in its parent run, so this edit was not saved.",
  [INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_LOST]:
    "This inline workflow is no longer a step of its parent, so this edit was not saved.",
  [INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRITE_FAILED]:
    "This edit could not be saved to the parent workflow.",
};

/** Codicon of the Test run button, the wrapper-row badge and the run list (`codicon-debug-alt`). */
export const INLINE_TEST_RUN_ICON = "debug-alt";

/**
 * What put a step into the queue through `INSERT_WORKFLOW_STEP`. It labels the
 * edit in logs and in an inline projection's undo history, so a step made by
 * the Add step menu isn't described as a clipboard paste.
 */
export const INSERT_STEP_SOURCES = {
  PASTE: "paste",
  NEW_STEP: "new-step",
  PRESET: "preset",
  FAVORITE: "favorite",
} as const;
export type InsertStepSource =
  (typeof INSERT_STEP_SOURCES)[keyof typeof INSERT_STEP_SOURCES];

export const INSERT_STEP_SOURCE_LABELS: Record<InsertStepSource, string> = {
  [INSERT_STEP_SOURCES.PASTE]: "Clipboard paste",
  [INSERT_STEP_SOURCES.NEW_STEP]: "Add step",
  [INSERT_STEP_SOURCES.PRESET]: "Add step preset",
  [INSERT_STEP_SOURCES.FAVORITE]: "Add favorite workflow",
};

/**
 * What a workflow step-preset write did, for the definition-write log and the
 * inline projection's undo label.
 */
export const STEP_PRESET_MUTATION_LABELS = {
  SAVE: "Save step preset",
  DELETE: "Delete step preset",
  /** The whole map replaced in one write (catalog include/uncheck, Remove unused). */
  REPLACE: "Update step presets",
} as const;
export type StepPresetMutationLabel =
  (typeof STEP_PRESET_MUTATION_LABELS)[keyof typeof STEP_PRESET_MUTATION_LABELS];

/** Why edits are off while the whole step list is read-only. */
export const STEP_LIST_READ_ONLY_LABEL = "Read-only workflow";

/** Wording of the inline-projection dashboard controls and banners. */
export const INLINE_PROJECTION_UI_TEXT = {
  /** Shown when the host refused a message because a projection is open (`INLINE_PROJECTION_ACTION_REFUSED`). */
  ACTION_REFUSED:
    "That action is not available inside an inline workflow. Go back to its parent workflow to use it.",
  /** Reopens a started inline workflow's path editable in a new parent run. */
  EDIT_IN_NEW_RUN_LABEL: "Edit in a new run",
  EDIT_IN_NEW_RUN_TITLE:
    "Prepares a new run of the parent workflow and opens this inline workflow in it, editable. This run stays as it is.",
  /** The Run control's replacement inside a projection. */
  TEST_RUN_LABEL: "Test run",
  /** The Test run control's tooltip while it can start a run. */
  TEST_RUN_TOOLTIP:
    "Runs this inline workflow on its own, isolated from the parent run, without changing it.",
  /** Why Test run is disabled, by cause. */
  TEST_RUN_DISABLED_UNCOMMITTED:
    "Make an edit first: this inline workflow is not part of the parent yet, and Test run runs what the parent has saved.",
  TEST_RUN_DISABLED_IN_FLIGHT:
    "Waiting for the parent to finish saving the latest edit. Test run runs what the parent has saved.",
  TEST_RUN_DISABLED_STARTING: "Starting the Test run…",
  TEST_RUN_DISABLED_DELETED:
    "The workflow this inline workflow belongs to has been deleted. Restore it to test it.",
  TEST_RUN_DISABLED_LIVE:
    "A Test run of this inline workflow is already active. Pause or stop it here, or open it from Test runs.",
  /** Pause and Stop with no Test run of this inline workflow active. */
  TEST_RUN_NONE_ACTIVE: "No Test run of this inline workflow is active",
  /** What Pause, Resume and Stop act on inside an inline workflow. */
  TEST_RUN_TARGET: "the Test run",
  /** The header's run segment inside an inline workflow's definition, and the run panel it opens. */
  TEST_RUNS_BUTTON: "Test runs",
  TEST_RUNS_NARROW: "Tests",
  TEST_RUNS_EMPTY: "No Test runs yet.",
  /** Breadcrumb stand-in for the frames between the parent and a Test run that the client has no labels for. */
  TEST_RUN_CRUMB_ELLIPSIS: "…",
  /** The wrapper-row badge; its tooltip names what clicking does. */
  TEST_RUN_BADGE_TITLE:
    "A Test run of this inline workflow is active. Open it.",
  /** Dialogs asking before a Test run starts. */
  TEST_RUN_REFUSED_TITLE: "Test run not started",
  TEST_RUN_CONFIRM_RUN: "Run test",
  TEST_RUN_CONFIRM_CANCEL: "Cancel",
  TEST_RUN_CONFIRM_PARENT_OUTPUT_TITLE: "Test run without parent output",
  TEST_RUN_CONFIRM_PARENT_OUTPUT_NOTE:
    "A Test run has no parent output to read, so a step that asks for it fails.",
  TEST_RUN_CONFIRM_WORKSPACE_TITLE: "Test run in the workspace checkout",
  /** Dry Run's "Test run checkout" section: where a Test run of the open inline workflow would execute (I11). */
  TEST_RUN_PLACEMENT_TITLE: "Test run checkout",
  TEST_RUN_PLACEMENT_ISOLATED_NOTE:
    "A Test run starts in a fresh worktree that is never merged and is kept afterwards. Nothing is created by this Dry Run.",
  TEST_RUN_PLACEMENT_HEAD_NOTE:
    "No base is set, so the worktree would start from the repository's current HEAD.",
  TEST_RUN_PLACEMENT_WORKSPACE_NOTE:
    "This Test run would run in the workspace checkout because",
  TEST_RUN_PLACEMENT_WORKSPACE_CONFIRM:
    "Test run asks you to confirm before it starts there.",
  TEST_RUN_PLACEMENT_UNRESOLVABLE_NOTE:
    "This Test run would be refused: its worktree would start from",
  /** Why the sub-workflow file picker is unavailable inside a projection. */
  BROWSE_UNAVAILABLE_TOOLTIP:
    "Browsing for a workflow file is not available inside an inline workflow. Type a path instead.",
  COMMIT_FAILURE_DISMISS: "Dismiss",
  /** Source labels beside an inherited value. */
  INHERITED_FROM_PARENT: "from parent",
  INHERITED_FROM_SETTINGS: "from settings",
  /** Shown for an omitted worktree: the child runs in its parent's checkout. */
  PARENT_CHECKOUT: "Parent's checkout",
  TRUSTED_ROOTS_PARENT_NOTE:
    "Inherited from the parent workflow and read-only here.",
  /** Save inside an inline workflow writes a standalone copy of it; the parent is not changed. */
  SAVE_COPY_TOOLTIP:
    "Save a copy of this inline workflow to a file. The parent workflow is not changed.",
  /** Save on a sub-workflow run writes a copy of that run's workflow. */
  SAVE_RUN_COPY_TOOLTIP:
    "Save a copy of this sub-workflow run's workflow to a file. The parent workflow is not changed.",
  SAVE_DISABLED_UNCOMMITTED:
    "Make an edit first: this inline workflow is not part of the parent yet, so there is nothing to save.",
  /** Header actions that act on the open workflow's own queue or lineage. */
  HEADER_ACTION_UNAVAILABLE:
    "Not available inside an inline workflow. Go back to the workflow first.",
  BREADCRUMB_BAR_LABEL: "Inline workflow location",
  /**
   * The banner on a joined child's run-mode frame whose attempt the parent has
   * already settled (phase 4 design §8.3, spec "Resolved questions"): an edit
   * there changes the definition the parent's next run uses, not what the
   * parent already ran.
   */
  PARENT_CONTINUED_NOTE:
    "The parent has continued past this step; this follow-up changes this step's definition for the next run of the parent, not what the parent already used",
  /** The root run a joined child belongs to, as a disabled control's target ("Execution is active for …"). */
  ROOT_RUN_TARGET: "the parent run",
  /** Header Continue on a stopped or failed joined child run (design §7.2, §8.3). */
  CONTINUE_CHILD_RUN_TITLE: "Continue this sub-workflow run",
  /** Why a step of a joined child's run-mode frame cannot be changed: it already ran. */
  RUN_MODE_EXECUTED_STEP_LABEL:
    "Read-only — this step already ran in the sub-workflow run",
  /** Header Stop's tooltip target while a run-mode frame shows a live child run. */
  STOP_CHILD_RUN_TARGET: "this sub-workflow run",
  /** Pause and Resume are not offered for a child run shown in a run-mode frame. */
  CHILD_RUN_NO_PAUSE: "Pause is not available for a sub-workflow run",
  /** Why every edit entry is off while a run-mode frame shows a child run. */
  RUN_MODE_READ_ONLY_LABEL: "Read-only — this is a sub-workflow run",
  /** The breadcrumb's attempt/pass picker. */
  BREADCRUMB_PICKER_LABEL: "Choose another run of this step",
  BREADCRUMB_ATTEMPT_ITEM: "Attempt",
  /** Label for the breadcrumb root while the host sent none. */
  BREADCRUMB_NAV_LABEL: "Inline workflow breadcrumb",
} as const;

/**
 * How a client-to-host message is treated while the client has inline frames.
 * The client's bound executor and working file stay the parent's, so the
 * question for every message is whether its handler could touch either.
 */
export const INLINE_PROJECTION_POLICY = {
  /** Reads or edits the projection itself (definition edits reach an inline dispatch arm). */
  SERVED: "served",
  /**
   * Workspace- or user-global: settings, registries, theme, logging, terminals
   * and other messages that never touch the bound executor or the parent's
   * definition. Workflow-scoped settings go through the projection's property
   * messages instead.
   */
  WORKSPACE_GLOBAL: "workspaceGlobal",
  /** Allowed only when the payload passes `isInlineProjectionConditionMet`. */
  CONDITIONAL: "conditional",
  /**
   * Moves the client to another workflow (New, a template, Load from File,
   * another loaded workflow, an imported or prepared run). The host leaves the
   * projection at the moment it switches (`InlineProjectionService.leaveForSwitch`,
   * or `loadRunViewForClient`), never before: a picker cancelled on the way
   * leaves the projection open, and the parent is never reloaded in between.
   */
  SWITCHES: "switches",
  /**
   * Acts on a lineage or run named in the payload (pause/stop, favorite,
   * schedule, export, duplicate, delete), or on the view it names (Save copies
   * the INLINE view itself), and never on the bound executor.
   */
  ADDRESSED: "addressed",
  /** Runs, switches or mutates the bound parent (or its history). */
  REFUSED: "refused",
} as const;

export type InlineProjectionPolicy =
  (typeof INLINE_PROJECTION_POLICY)[keyof typeof INLINE_PROJECTION_POLICY];

const IP = INLINE_PROJECTION_POLICY;

/**
 * The verdict for every message type the dashboard router handles. The router's
 * dispatch table is keyed by `ClientMessageType`, so registering a handler for
 * a type missing here fails typecheck: a new message cannot silently fall
 * through the inline gate. Anything absent at runtime (an unknown type) is
 * refused.
 */
export const INLINE_PROJECTION_MESSAGE_POLICY = {
  // ── Lifecycle and transport ──────────────────────────────────────────────
  [MESSAGE_TYPES.READY]: IP.SERVED, // the host reopens its own preferred chain
  [MESSAGE_TYPES.LOG_MESSAGE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.HOSTED_CONNECTION_HEARTBEAT]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.HOSTED_CONNECTION_HEARTBEAT_ACK]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.THEME_VARS_CAPTURED]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.LAYOUT_TIP_DISMISSED]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.BATCH_APPROVAL_RESPONSE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.CHOICE_RESPONSE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_EXTERNAL_FILE_ACCESS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.INITIALIZE_WORKSPACE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.OPEN_WORKSPACE_FOLDER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.RELOAD_WINDOW]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.EXECUTE_VSCODE_COMMAND]: IP.WORKSPACE_GLOBAL,

  // ── Dev tooling ──────────────────────────────────────────────────────────
  [MESSAGE_TYPES.DEV_BUILD_EXTENSION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_BUILD_WEBVIEW]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_BUILD_ALL]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_RELOAD_WINDOW]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_RESTART_EXTENSION_HOST]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_BUILD_EXTENSION_AND_RELOAD]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_BUILD_WEBVIEW_AND_RELOAD]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_BUILD_ALL_AND_RELOAD]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_RUN_TESTS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_SEND_TEST_NOTIFICATION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEV_REQUEST_STATUS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UX_SNAPSHOT_CAPTURE]: IP.WORKSPACE_GLOBAL,

  // ── License ──────────────────────────────────────────────────────────────
  [MESSAGE_TYPES.ACTIVATE_LICENSE_KEY]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.IMPORT_LICENSE_FILE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEACTIVATE_LICENSE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_LICENSE_MACHINES]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_ABOUT_INFO]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.CHECK_FOR_UPDATES]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.START_SERVER_UPDATE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_LICENSE_SEAT_USAGE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DEACTIVATE_LICENSE_MACHINE]: IP.WORKSPACE_GLOBAL,

  // ── Navigation and the projection itself ─────────────────────────────────
  [MESSAGE_TYPES.OPEN_INLINE_PROJECTION]: IP.SERVED,
  [MESSAGE_TYPES.EDIT_INLINE_IN_NEW_RUN]: IP.SWITCHES, // prepares a run and reopens the path in it; offered in run mode and on a started wrapper
  [MESSAGE_TYPES.OPEN_INLINE_ADDRESS]: IP.SWITCHES, // closes this client's stack and restores the chain the address names
  [MESSAGE_TYPES.CLOSE_INLINE_PROJECTION]: IP.SERVED,
  [MESSAGE_TYPES.RUN_INLINE_TEST]: IP.SERVED, // the one run a projection offers: it never touches the bound parent
  [MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS]: IP.SERVED,
  [MESSAGE_TYPES.COPY_INLINE_DEFINITION]: IP.SERVED, // read-only: builds a copy for the editor draft and never touches the bound parent
  [MESSAGE_TYPES.LOAD_INLINE_COPY_SOURCE]: IP.SERVED, // read-only: reads the parent lineage's copy-source record
  [MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION]: IP.SERVED, // its commit edits through the projection commit when the address is INLINE, never through the bound parent
  [MESSAGE_TYPES.LOAD_RUN_VIEW]: IP.SERVED, // lineage addresses only; clears the frames
  [MESSAGE_TYPES.FIND_IN_RUN_VIEW]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES]: IP.WORKSPACE_GLOBAL, // read-only slice of a run's cached history; never binds or switches the view
  [MESSAGE_TYPES.GET_RECENT_WORKFLOWS]: IP.SERVED,
  [MESSAGE_TYPES.GET_WORKFLOWS_LIST]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT]: IP.SERVED, // echoes the index back to this client

  // ── Definition edits (an inline dispatch arm commits each one) ───────────
  [MESSAGE_TYPES.UPDATE_PROMPT]: IP.SERVED,
  [MESSAGE_TYPES.UPDATE_STEP_COLOR]: IP.SERVED,
  [MESSAGE_TYPES.UPDATE_STEPS]: IP.SERVED,
  [MESSAGE_TYPES.INSERT_WORKFLOW_STEP]: IP.SERVED,
  [MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET]: IP.SERVED, // an inline dispatch arm writes the projection's own map
  [MESSAGE_TYPES.UPDATE_FINAL_PROMPT]: IP.SERVED,
  [MESSAGE_TYPES.DELETE_PROMPT]: IP.SERVED,
  [MESSAGE_TYPES.REORDER_PROMPTS]: IP.SERVED,
  [MESSAGE_TYPES.UNDO_REDO_SYNC]: IP.SERVED,
  [MESSAGE_TYPES.UPDATE_WORKFLOW_NAME]: IP.SERVED,
  [MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY]: IP.SERVED,
  [MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES]: IP.SERVED,
  // Queue actions append to the projection; every other action runs the parent.
  [MESSAGE_TYPES.EXECUTE_PROMPT]: IP.CONDITIONAL,

  // ── Editor support (reads the projection or nothing, never the parent) ───
  [MESSAGE_TYPES.REQUEST_COMPLETIONS]: IP.SERVED,
  [MESSAGE_TYPES.SCRIPT_COMPLETIONS_REQUEST]: IP.SERVED,
  [MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_REQUEST]: IP.SERVED,
  [MESSAGE_TYPES.PERMISSION_COMPLETIONS_REQUEST]: IP.SERVED,
  [MESSAGE_TYPES.REQUEST_EXECUTION_PREVIEW]: IP.SERVED,
  [MESSAGE_TYPES.REQUEST_ATTACHMENT_TOKEN_COUNTS]: IP.SERVED,
  [MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW]: IP.SERVED,
  [MESSAGE_TYPES.OPEN_PRIOR_CONTEXT]: IP.SERVED,
  [MESSAGE_TYPES.VALIDATE_FILE_REF]: IP.SERVED,
  [MESSAGE_TYPES.VALIDATE_CONTEXT_REFS]: IP.SERVED,
  [MESSAGE_TYPES.VALIDATE_WORKFLOW_DOCUMENT]: IP.SERVED,
  [MESSAGE_TYPES.BRANCH_LIST_REQUEST]: IP.SERVED,
  [MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_REQUEST]: IP.SERVED,
  // Read-only reference building for a typed sub-workflow path.
  [MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE]: IP.SERVED,
  [MESSAGE_TYPES.OPEN_FILE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.OPEN_PROMPT_FILE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_FILE_PREVIEW_URI]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SAVE_PASTED_IMAGE]: IP.WORKSPACE_GLOBAL, // writes only the temp attachments directory
  [MESSAGE_TYPES.SAVE_DROPPED_FILE]: IP.WORKSPACE_GLOBAL, // writes only the attachments directory
  [MESSAGE_TYPES.RESOLVE_DROPPED_URI]: IP.WORKSPACE_GLOBAL, // reads a path; writes only the attachments directory
  [MESSAGE_TYPES.CREATE_END_CONDITION_SCRIPT]: IP.WORKSPACE_GLOBAL, // writes a sample script file only
  [MESSAGE_TYPES.OPEN_SETTINGS_FILE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.OPEN_SKILL]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.OPEN_WEB_LINK]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.OPEN_GIT_CHANGE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SPELLING_ADD_WORD]: IP.WORKSPACE_GLOBAL,

  // ── Settings: global and workspace scope only ────────────────────────────
  [MESSAGE_TYPES.OPEN_SETTINGS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UPDATE_GLOBAL_SETTING]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.GET_CONFIG]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UPDATE_CONFIG]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SET_AS_DEFAULT]: IP.WORKSPACE_GLOBAL, // writes the user's default, not the definition
  [MESSAGE_TYPES.CHANGE_HARNESS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.CHANGE_MODEL]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.CHANGE_AGENT]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.CHANGE_RESUME_SESSION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.CHANGE_MCP_SERVERS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.RETRY_HARNESS_DETECTION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SET_STATUS_LINE_FORMAT_MODE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UPDATE_CONFIRM_DELETE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UPDATE_CONFIRM_RESET]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UPDATE_CONFIRM_CONTINUATION_DISCARD]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UPDATE_CONFIRM_RERUN]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UPDATE_EXTERNAL_ROOT_DECISION]: IP.WORKSPACE_GLOBAL, // workspace trust store only
  // Adds to `permissions.trustedExternalRoots`, or, with a workflow `target`,
  // to the bound workflow's own list: the parent's.
  [MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT]: IP.CONDITIONAL,
  [MESSAGE_TYPES.ENABLE_SERVER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DISABLE_SERVER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.RESTART_SERVER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REGENERATE_SERVER_TOKEN]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.GENERATE_SERVER_CERT]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DOWNLOAD_SERVER_CERT]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_HARNESS_USAGE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REFRESH_HARNESS_USAGE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_WORKSPACE_STATS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REFRESH_WORKSPACE_STATS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.OPEN_VSCODE_MCP_BROWSER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.EXIT_IDLE_TERMINALS]: IP.WORKSPACE_GLOBAL,

  // ── Worktree management (workspace-wide, guarded by worktree leases) ─────
  [MESSAGE_TYPES.REQUEST_WORKTREE_MANAGEMENT_STATE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SYNC_NAMED_WORKTREE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UPDATE_NAMED_WORKTREE_FROM_SOURCE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.OPEN_WORKTREE_OWNER]: IP.WORKSPACE_GLOBAL,

  // ── Registries ───────────────────────────────────────────────────────────
  [MESSAGE_TYPES.REQUEST_MCP_REGISTRY_SERVERS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SAVE_MCP_REGISTRY_SERVER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DELETE_MCP_REGISTRY_SERVER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_MCP_LOCAL_SCAN]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_MCP_REGISTRY_SEARCH]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.EXPORT_MCP_TO_HARNESS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DELETE_MCP_FROM_HARNESS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_MCP_CONFIG_PREVIEW]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_LSP_SERVERS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.CLOSE_LSP_MANAGER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_LSP_LOCAL_SCAN]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.EXPORT_LSP_DEFINITION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SAVE_LSP_DEFINITION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DELETE_LSP_DEFINITION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.INSTALL_LSP_SERVER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.RESTART_LSP_SERVER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_LSP_APPROVAL]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.STOP_LSP_SERVER]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_SECRET_REGISTRY]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SET_SECRET]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DELETE_SECRET]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_HARNESS_FILES]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.EXPORT_TO_HARNESS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.IMPORT_TO_CTRLYOKE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DELETE_FROM_HARNESS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SYNC_ALL_TO_HARNESS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.DELETE_ALL_FROM_HARNESS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.OPEN_HARNESS_DIR]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_SEARCH]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_AUDITS]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_REGISTRY_SKILL_LOCATION]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.INSTALL_REGISTRY_SKILL]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_UPDATE_CHECK]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TEMPLATE_CATALOG_REQUEST]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_COMMUNITY_TEMPLATE_INDEX]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.INSTALL_COMMUNITY_TEMPLATE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.UNINSTALL_COMMUNITY_TEMPLATE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SET_DEFAULT_TEMPLATE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SET_TEMPLATE_VARIABLE_DEFAULTS]: IP.WORKSPACE_GLOBAL,

  // ── History reads (the run panel lists test runs through these) ──────────
  [MESSAGE_TYPES.LOAD_RUN_SUMMARIES]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SEARCH_HISTORY]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.HISTORY_TRASH_LIST_REQUEST]: IP.WORKSPACE_GLOBAL,

  // ── Terminals (addressed by session id; a shell is not the bound run) ────
  [MESSAGE_TYPES.TERMINAL_INPUT]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TERMINAL_RESIZE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TERMINAL_VIEWPORT_HINT]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TERMINAL_SPAWN_SHELL]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TERMINAL_RESTART_SHELL]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TERMINAL_CLOSE_SHELL]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TERMINAL_CLOSE_AI_CLI]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TERMINAL_CLAIM_CONTROL]: IP.WORKSPACE_GLOBAL,

  // ── Switching to another workflow (leaves the projection at the switch) ──
  [MESSAGE_TYPES.CLEAR_WORKFLOW]: IP.SWITCHES,
  [MESSAGE_TYPES.CREATE_WORKFLOW]: IP.SWITCHES,
  [MESSAGE_TYPES.SELECT_FILE]: IP.SWITCHES, // the dialog first; it switches only on a pick
  [MESSAGE_TYPES.LOAD_WORKFLOW]: IP.SWITCHES,
  [MESSAGE_TYPES.SWITCH_WORKFLOW]: IP.SWITCHES,
  [MESSAGE_TYPES.IMPORT_RUN]: IP.SWITCHES,
  [MESSAGE_TYPES.IMPORT_RUN_AND_CONTINUE]: IP.SWITCHES,
  [MESSAGE_TYPES.OPEN_IMPORTED_RUN]: IP.SWITCHES,
  [MESSAGE_TYPES.PREPARE_NEW_RUN]: IP.SWITCHES,
  // Pickers and previews on the way to a switch: they change nothing.
  [MESSAGE_TYPES.NEW_WORKFLOW]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.TEMPLATE_SELECTED]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.SELECT_RUN_BUNDLE]: IP.WORKSPACE_GLOBAL,
  [MESSAGE_TYPES.REQUEST_RUN_IMPORT_PREVIEW]: IP.WORKSPACE_GLOBAL,

  // ── Acting on a workflow named in the payload ────────────────────────────
  // Save reads the addressed lineage's working file (every inline edit is
  // already committed there) and writes only the chosen file or template.
  [MESSAGE_TYPES.SAVE_WORKFLOW_REQUEST]: IP.ADDRESSED,
  [MESSAGE_TYPES.CHECK_SAVE_PATH]: IP.ADDRESSED,
  [MESSAGE_TYPES.SAVE_WORKFLOW]: IP.ADDRESSED,
  [MESSAGE_TYPES.SAVE_WORKFLOW_AS_TEMPLATE]: IP.ADDRESSED,
  [MESSAGE_TYPES.BROWSE_SAVE_LOCATION]: IP.WORKSPACE_GLOBAL,
  // Pausing, resuming or stopping a named run (a Test run, or a switcher row);
  // never the client's bound executor.
  [MESSAGE_TYPES.PAUSE_RUN]: IP.ADDRESSED,
  [MESSAGE_TYPES.RESUME_RUN]: IP.ADDRESSED, // the header's Resume for a paused Test run
  [MESSAGE_TYPES.CANCEL_PAUSE_RUN]: IP.ADDRESSED,
  [MESSAGE_TYPES.STOP_RUN]: IP.ADDRESSED,
  [MESSAGE_TYPES.TOGGLE_WORKFLOW_FAVORITE]: IP.ADDRESSED,
  [MESSAGE_TYPES.SET_SCHEDULE]: IP.ADDRESSED,
  [MESSAGE_TYPES.CLEAR_SCHEDULE]: IP.ADDRESSED,
  [MESSAGE_TYPES.REQUEST_RUN_EXPORT_INFO]: IP.ADDRESSED,
  [MESSAGE_TYPES.EXPORT_RUN]: IP.ADDRESSED,
  [MESSAGE_TYPES.CREATE_WORKFLOW_VARIANT]: IP.ADDRESSED,
  // Deleting the projection's own root works as it does from the root: the
  // view stays, read-only, under the deleted banner (it carries the root's key).
  [MESSAGE_TYPES.DELETE_RUN_HISTORY]: IP.ADDRESSED,
  [MESSAGE_TYPES.DELETE_ALL_RUNS_FOR_LINEAGE]: IP.ADDRESSED,
  [MESSAGE_TYPES.REMOVE_WORKFLOW_HISTORY]: IP.ADDRESSED,
  // Recently deleted entries: Undo restores the workflow under an open inline
  // workflow, which then re-resolves against it as before.
  [MESSAGE_TYPES.HISTORY_TRASH_RESTORE]: IP.ADDRESSED,
  [MESSAGE_TYPES.HISTORY_TRASH_PURGE]: IP.ADDRESSED,
  [MESSAGE_TYPES.HISTORY_TRASH_EMPTY]: IP.ADDRESSED,

  // ── Refused: run, continue or rewrite the bound parent ─────────────────────
  [MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE]: IP.REFUSED, // BROWSE_UNAVAILABLE_TOOLTIP
  [MESSAGE_TYPES.APPEND_FILE]: IP.REFUSED,
  [MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW]: IP.REFUSED,
  [MESSAGE_TYPES.EDIT_FILE]: IP.REFUSED,
  [MESSAGE_TYPES.RUN]: IP.REFUSED,
  [MESSAGE_TYPES.PAUSE]: IP.REFUSED,
  [MESSAGE_TYPES.RESUME]: IP.REFUSED,
  [MESSAGE_TYPES.STOP]: IP.REFUSED,
  [MESSAGE_TYPES.SHOW_OUTPUT]: IP.REFUSED,
  [MESSAGE_TYPES.EXPORT_OUTPUT]: IP.REFUSED,
  [MESSAGE_TYPES.SEND_STEER_MESSAGE]: IP.REFUSED,
  [MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN]: IP.REFUSED,
  [MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL]: IP.REFUSED,
  [MESSAGE_TYPES.RUN_IN_NEW_WORKFLOW]: IP.REFUSED,
  [MESSAGE_TYPES.SET_START_POSITION]: IP.REFUSED,
  [MESSAGE_TYPES.DISCARD_CONTINUATION]: IP.REFUSED,
  [MESSAGE_TYPES.RESOLVE_RUN_DEFINITION_CHANGE]: IP.REFUSED,
  [MESSAGE_TYPES.OPEN_WORKTREE]: IP.REFUSED,
  [MESSAGE_TYPES.VIEW_WORKTREE_DIFF]: IP.REFUSED,
  [MESSAGE_TYPES.MERGE_WORKTREE]: IP.REFUSED,
  [MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW]: IP.REFUSED,
  [MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE]: IP.REFUSED,
  [MESSAGE_TYPES.SAVE_OUTPUT_SNAPSHOT]: IP.REFUSED,
  [MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT]: IP.REFUSED,
  // Reads one child attempt's history; served in a run-mode frame for that frame's own child or a descendant.
  [MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES]: IP.REFUSED,
  // Both name the runs they act on and never touch the bound executor, so any frame may send them.
  [MESSAGE_TYPES.LIST_STEP_CHILD_RUNS]: IP.ADDRESSED,
  [MESSAGE_TYPES.DELETE_CHILD_RUN]: IP.ADDRESSED,
  [MESSAGE_TYPES.WORKFLOW_VARIANT_CREATED]: IP.REFUSED,
  [MESSAGE_TYPES.WORKFLOW_VARIANT_FAILED]: IP.REFUSED,
  [MESSAGE_TYPES.CREATE_CUSTOM_TEMPLATE]: IP.REFUSED,
  [MESSAGE_TYPES.BROWSE_TEMPLATE_FILE]: IP.REFUSED,
  [MESSAGE_TYPES.CLEAR_WORKFLOW_HISTORY]: IP.REFUSED,
  [MESSAGE_TYPES.HISTORY_CLEAR_PREVIEW_REQUEST]: IP.REFUSED,
  [MESSAGE_TYPES.EXECUTE_DRAFT]: IP.REFUSED,
  [MESSAGE_TYPES.SEED_NEW_RUN]: IP.REFUSED,
  [MESSAGE_TYPES.START_NEW_RUN_INSTEAD]: IP.REFUSED,
  [MESSAGE_TYPES.CONTINUE_RUN]: IP.REFUSED,
  [MESSAGE_TYPES.APPEND_AND_CONTINUE_RUN]: IP.REFUSED,
  [MESSAGE_TYPES.STOP_CLI_RUN]: IP.REFUSED,
  [MESSAGE_TYPES.STOP_SIBLING_RUN]: IP.REFUSED,
  // Names the child run its run-mode frame shows; served only there, while bound to the live child.
  [MESSAGE_TYPES.STOP_CHILD_RUN]: IP.REFUSED,
  // Names the child run its run-mode frame shows; served only there, for a joined child.
  [MESSAGE_TYPES.CONTINUE_CHILD_RUN]: IP.REFUSED,
  // Name the run they change; served in a run-mode frame like the changes dialog's messages.
  [MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK]: IP.REFUSED,
  [MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK]: IP.REFUSED,
  [MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK]: IP.REFUSED,
  [MESSAGE_TYPES.UNDO_PROMPT_CHANGES]: IP.REFUSED,
  [MESSAGE_TYPES.REDO_PROMPT_CHANGES]: IP.REFUSED,
  [MESSAGE_TYPES.UNDO_WORKFLOW_CHANGES]: IP.REFUSED,
  [MESSAGE_TYPES.REDO_WORKFLOW_CHANGES]: IP.REFUSED,
} as const satisfies Partial<Record<MessageType, InlineProjectionPolicy>>;

/** A client-to-host message type the inline gate classifies. */
export type ClientMessageType = keyof typeof INLINE_PROJECTION_MESSAGE_POLICY;

/** Whether a message type is one the inline gate classifies. */
export function isClientMessageType(type: unknown): type is ClientMessageType {
  return (
    typeof type === "string" &&
    Object.prototype.hasOwnProperty.call(INLINE_PROJECTION_MESSAGE_POLICY, type)
  );
}

/**
 * The `EXECUTE_PROMPT` actions a projection serves. Queueing appends a step to
 * the projection's definition; every other action runs or continues the
 * client's bound executor, which is the parent's.
 */
export const INLINE_PROJECTION_QUEUE_ACTIONS: ReadonlySet<ActionType> =
  new Set<ActionType>([ACTION_TYPES.QUEUE, ACTION_TYPES.QUEUE_NEXT]);

/** Whether an `EXECUTE_PROMPT` action only appends a step (never runs one). */
export function isInlineProjectionQueueAction(action: unknown): boolean {
  return INLINE_PROJECTION_QUEUE_ACTIONS.has(action as ActionType);
}

/**
 * Payload rule for a `CONDITIONAL` type. `EXECUTE_PROMPT` is served only for
 * its queue actions; `BROWSE_AND_ADD_EXTERNAL_ROOT` only without a workflow
 * `target`, since that form edits the bound parent's own roots.
 */
function isInlineProjectionConditionMet(
  type: ClientMessageType,
  message: { action?: unknown; target?: unknown }
): boolean {
  switch (type) {
    case MESSAGE_TYPES.EXECUTE_PROMPT:
      return isInlineProjectionQueueAction(message.action);
    case MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT:
      return message.target !== PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS;
    default:
      return false;
  }
}

/**
 * The one gate for a client with inline frames. Served, workspace-global,
 * switching and addressed types pass, a conditional type passes when its payload rule does, and
 * everything else (refused or unknown) is refused.
 */
export function isInlineProjectionAllowedRequest(message: unknown): boolean {
  const request = (message ?? {}) as {
    type?: unknown;
    action?: unknown;
    target?: unknown;
  };
  if (!isClientMessageType(request.type)) {
    return false;
  }
  switch (INLINE_PROJECTION_MESSAGE_POLICY[request.type]) {
    case INLINE_PROJECTION_POLICY.SERVED:
    case INLINE_PROJECTION_POLICY.WORKSPACE_GLOBAL:
    case INLINE_PROJECTION_POLICY.SWITCHES:
    case INLINE_PROJECTION_POLICY.ADDRESSED:
      return true;
    case INLINE_PROJECTION_POLICY.CONDITIONAL:
      return isInlineProjectionConditionMet(request.type, request);
    default:
      return false;
  }
}

/**
 * Served types that only read, and so stay available while a client views a
 * run-mode inline frame (a sub-workflow child run, read-only until phase 4).
 */
const CHILD_RUN_VIEW_READ_ONLY_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.READY,
  MESSAGE_TYPES.LOAD_RUN_VIEW,
  MESSAGE_TYPES.GET_RECENT_WORKFLOWS,
  MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT,
  MESSAGE_TYPES.OPEN_PRIOR_CONTEXT,
  MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW,
]);

/**
 * Reads that answer from the run's recorded state or the client's bound
 * instance and change nothing, so a child view offers them like any run view.
 */
const CHILD_RUN_VIEW_RECORD_READ_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
  MESSAGE_TYPES.SHOW_OUTPUT,
  MESSAGE_TYPES.EXPORT_OUTPUT,
  MESSAGE_TYPES.VIEW_WORKTREE_DIFF,
  MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW,
  // Counts prior-context refs against the shown child run (`PromptEditorSupportService`
  // reads `getShownChildRunAddress`), so the footer's token count works there.
  MESSAGE_TYPES.REQUEST_ATTACHMENT_TOKEN_COUNTS,
]);

/**
 * Traffic that names a run explicitly: the changes dialog's history read and
 * undo/redo, and output bookmark changes. A run-mode frame serves them only for the
 * run it shows or one of that run's descendants (`namesShownRun`); a message
 * naming the root or a sibling would restore files for a run the client is
 * not looking at.
 */
const CHILD_RUN_VIEW_SCOPED_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES,
  MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
  MESSAGE_TYPES.REDO_PROMPT_CHANGES,
  MESSAGE_TYPES.UNDO_WORKFLOW_CHANGES,
  MESSAGE_TYPES.REDO_WORKFLOW_CHANGES,
  MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
  MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
  MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK,
]);

/**
 * Controls on a live headless turn. They act on the client's bound instance,
 * so they are safe in a child view only while that instance is the live child
 * itself; against anything else they would steer the root run.
 */
const CHILD_RUN_VIEW_LIVE_CONTROL_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL,
  MESSAGE_TYPES.SEND_STEER_MESSAGE,
  MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN,
  MESSAGE_TYPES.STOP_CHILD_RUN,
]);

/**
 * Projection navigation a client viewing a run-mode frame still needs: Back
 * (`CLOSE_INLINE_PROJECTION`) and opening a deeper level. Neither edits or
 * runs anything; the host decides each frame's mode.
 */
const INLINE_RUN_VIEW_NAVIGATION_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
  MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
]);

/**
 * The inline path's Test runs, which a run-mode frame offers like a
 * definition frame: the header's Test run slot and its run list. A Test run
 * reads what the root run committed and runs in its own lineage, so neither
 * message touches the bound parent or the shown child.
 */
const INLINE_RUN_VIEW_TEST_RUN_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.RUN_INLINE_TEST,
  MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
]);

/**
 * What a run-mode frame showing a joined child run (`joinedChild`) also
 * serves: step and settings edits, including Undo/Redo, committed into the
 * root run through the child's definition transaction, and Continue. The
 * workflow name is fixed once the child starts. `EXECUTE_PROMPT` passes by its
 * action ({@link INLINE_RUN_VIEW_COMPOSER_ACTIONS}).
 */
const JOINED_CHILD_RUN_VIEW_MUTATION_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.UPDATE_PROMPT,
  MESSAGE_TYPES.UPDATE_STEP_COLOR,
  MESSAGE_TYPES.UPDATE_STEPS,
  MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
  MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
  MESSAGE_TYPES.DELETE_PROMPT,
  MESSAGE_TYPES.REORDER_PROMPTS,
  MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
  MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES,
  MESSAGE_TYPES.UNDO_REDO_SYNC,
  MESSAGE_TYPES.CONTINUE_CHILD_RUN,
]);

/**
 * The step editor's reads, which a joined child's editable frame needs as a
 * definition frame does. They read the projection or nothing, never the
 * bound parent.
 */
const JOINED_CHILD_RUN_VIEW_EDITOR_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.REQUEST_COMPLETIONS,
  MESSAGE_TYPES.SCRIPT_COMPLETIONS_REQUEST,
  MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_REQUEST,
  MESSAGE_TYPES.PERMISSION_COMPLETIONS_REQUEST,
  MESSAGE_TYPES.REQUEST_EXECUTION_PREVIEW,
  MESSAGE_TYPES.VALIDATE_FILE_REF,
  MESSAGE_TYPES.VALIDATE_CONTEXT_REFS,
  MESSAGE_TYPES.VALIDATE_WORKFLOW_DOCUMENT,
  MESSAGE_TYPES.BRANCH_LIST_REQUEST,
  MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_REQUEST,
  MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
]);

/**
 * The composer actions a joined child's run-mode frame serves: the queue
 * actions append to the child, and the run actions append and then continue
 * the child directly (design §7.2). `RUN_PARALLEL` is not one: it joins the
 * bound executor's live group.
 */
export const INLINE_RUN_VIEW_COMPOSER_ACTIONS: ReadonlySet<ActionType> =
  new Set<ActionType>([
    ACTION_TYPES.QUEUE,
    ACTION_TYPES.QUEUE_NEXT,
    ACTION_TYPES.RUN,
    ACTION_TYPES.RUN_NEXT,
    ACTION_TYPES.RUN_BEFORE_CURRENT,
  ]);

/** Whether a composer action appends a step to a joined child and then continues it. */
export function isInlineRunViewContinueAction(action: unknown): boolean {
  return (
    INLINE_RUN_VIEW_COMPOSER_ACTIONS.has(action as ActionType) &&
    !isInlineProjectionQueueAction(action)
  );
}

/** Options the host computes for {@link isInlineRunViewAllowedRequest}; never read from the message. */
export interface InlineRunViewGateOptions {
  /** The client is bound to the live child instance its frame shows. */
  boundToLiveChild?: boolean;
  /** A run-naming message (changes dialog, bookmarks) names the shown run or one beneath it. */
  namesShownRun?: boolean;
  /** The frame shows a joined (inline, trusted) child run, whose definition is editable. */
  joinedChild?: boolean;
  /**
   * A direct continue of the shown child is still preparing, so the client is
   * not bound to it yet: only its Stop is admitted (the host latches it).
   */
  preparingChild?: boolean;
}

/**
 * The gate for a client whose innermost inline frame is in run mode (it shows
 * a child run). Anything that edits, runs or continues would act on the parent
 * through the client's bound executor, which a run-mode frame does not own, so
 * only workspace-global, switching, addressed and read-only types pass, plus
 * the recorded-state reads, projection navigation and the path's Test runs, the changes dialog's
 * and bookmarks' run-naming messages when they name the shown run or a descendant
 * (`namesShownRun`), and the live controls while the client is bound to the
 * live child (`boundToLiveChild`). A joined child (`joinedChild`) also serves
 * its step and settings edits, the step editor's reads, the composer and
 * Continue, which the host routes to the child, never the bound parent.
 */
export function isInlineRunViewAllowedRequest(
  message: unknown,
  options: InlineRunViewGateOptions = {}
): boolean {
  const { type, action } = (message ?? {}) as {
    type?: unknown;
    action?: unknown;
  };
  if (!isClientMessageType(type)) return false;
  if (CHILD_RUN_VIEW_SCOPED_TYPES.has(type)) {
    return options.namesShownRun === true;
  }
  if (INLINE_RUN_VIEW_NAVIGATION_TYPES.has(type)) return true;
  if (INLINE_RUN_VIEW_TEST_RUN_TYPES.has(type)) return true;
  if (CHILD_RUN_VIEW_READ_ONLY_TYPES.has(type)) return true;
  if (CHILD_RUN_VIEW_RECORD_READ_TYPES.has(type)) return true;
  if (CHILD_RUN_VIEW_LIVE_CONTROL_TYPES.has(type)) {
    return (
      options.boundToLiveChild === true ||
      (type === MESSAGE_TYPES.STOP_CHILD_RUN && options.preparingChild === true)
    );
  }
  if (
    JOINED_CHILD_RUN_VIEW_MUTATION_TYPES.has(type) ||
    JOINED_CHILD_RUN_VIEW_EDITOR_TYPES.has(type)
  ) {
    return options.joinedChild === true;
  }
  if (type === MESSAGE_TYPES.EXECUTE_PROMPT) {
    return (
      options.joinedChild === true &&
      INLINE_RUN_VIEW_COMPOSER_ACTIONS.has(action as ActionType)
    );
  }
  switch (INLINE_PROJECTION_MESSAGE_POLICY[type]) {
    case INLINE_PROJECTION_POLICY.WORKSPACE_GLOBAL:
    case INLINE_PROJECTION_POLICY.SWITCHES:
    case INLINE_PROJECTION_POLICY.ADDRESSED:
      return true;
    default:
      return false;
  }
}

/** The queue position an `EXECUTE_PROMPT` action appends at. */
export function queuePositionForAction(action: ActionType): QueuePosition {
  switch (action) {
    case ACTION_TYPES.RUN_NEXT:
    case ACTION_TYPES.QUEUE_NEXT:
      return QUEUE_POSITION.NEXT;
    case ACTION_TYPES.RUN_BEFORE_CURRENT:
      return QUEUE_POSITION.BEFORE_CURRENT;
    case ACTION_TYPES.RUN_PARALLEL:
      return QUEUE_POSITION.PARALLEL_WITH_CURRENT;
    case ACTION_TYPES.RUN:
    case ACTION_TYPES.QUEUE:
      return QUEUE_POSITION.END;
  }
}

// ============================================================================
// RUN DEFINITION INTEGRITY - run files checked against their user-home anchor
// ============================================================================

/**
 * How a run/draft definition on disk compares with the anchor ctrlyoke
 * recorded the last time one of its own writers wrote it
 * (`src/utils/RunDefinitionAnchor.ts`).
 */
export const RUN_DEFINITION_INTEGRITY = {
  /** The file is not at a run-storage path ctrlyoke can anchor. */
  UNANCHORABLE: "unanchorable",
  /**
   * Workspace storage mode only: no anchor, although every run present when
   * anchoring began was given one. Created by something other than a ctrlyoke
   * writer, or copied in from another machine. Untrusted until the user
   * accepts it.
   */
  UNRECORDED: "unrecorded",
  TRUSTED: "trusted",
  /** Changed by something other than a ctrlyoke writer. */
  CHANGED_OUTSIDE: "changedOutside",
} as const;

export type RunDefinitionIntegrity =
  (typeof RUN_DEFINITION_INTEGRITY)[keyof typeof RUN_DEFINITION_INTEGRITY];

/** The user's answer to a run definition changed outside ctrlyoke. */
export const RUN_DEFINITION_DECISIONS = {
  /** Trust the definition as it is now on disk. */
  ACCEPT: "accept",
  /** Put back the last definition ctrlyoke wrote. */
  RESTORE: "restore",
} as const;

export type RunDefinitionDecision =
  (typeof RUN_DEFINITION_DECISIONS)[keyof typeof RUN_DEFINITION_DECISIONS];

/** Which part of a definition an outside change touched. */
export const RUN_DEFINITION_CHANGE_SCOPES = {
  WORKFLOW: "workflow",
  STEP: "step",
  FINAL_STEP: "finalStep",
} as const;

export type RunDefinitionChangeScope =
  (typeof RUN_DEFINITION_CHANGE_SCOPES)[keyof typeof RUN_DEFINITION_CHANGE_SCOPES];

/** One part of a definition changed outside ctrlyoke, for warnings. */
export interface RunDefinitionChange {
  scope: RunDefinitionChangeScope;
  /** 1-based, for `STEP` only. */
  stepNumber?: number;
  /** Changed field names; `added`/`removed` for a whole step. */
  fields: string[];
}

// ============================================================================
// HISTORY TRASH - Recently deleted run history
// ============================================================================

/** What one Recently deleted entry holds; a bulk delete is always one entry. */
export const HISTORY_TRASH_ENTRY_KINDS = {
  /** One run of one lineage. */
  RUN: "run",
  /** A whole lineage: descriptor, draft, and every run. */
  LINEAGE: "lineage",
  /** Every run of one lineage ("Delete all runs"); the lineage itself stays. */
  LINEAGE_RUNS: "lineageRuns",
  /** Clear all history: every lineage that was not live. */
  ALL: "all",
} as const;

export type HistoryTrashEntryKind =
  (typeof HISTORY_TRASH_ENTRY_KINDS)[keyof typeof HISTORY_TRASH_ENTRY_KINDS];

/** Outcome kinds reported by HISTORY_TRASH_RESULT. */
export const HISTORY_TRASH_ACTIONS = {
  RESTORE: "restore",
  PURGE: "purge",
  EMPTY: "empty",
} as const;

export type HistoryTrashAction =
  (typeof HISTORY_TRASH_ACTIONS)[keyof typeof HISTORY_TRASH_ACTIONS];

/**
 * Typed confirmation the host requires on CLEAR_WORKFLOW_HISTORY and
 * HISTORY_TRASH_EMPTY. Checked host-side too, so no client can trigger a
 * whole-history operation with one untyped message.
 */
export const CLEAR_HISTORY_CONFIRMATION_PHRASE = "clear history";
export const EMPTY_TRASH_CONFIRMATION_PHRASE = "empty trash";

/** Default and minimum for `storage.trashRetentionDays`. */
export const DEFAULT_TRASH_RETENTION_DAYS = 30;
export const MIN_TRASH_RETENTION_DAYS = 1;

// ============================================================================
// WORKFLOW DELETE SCOPES - History/context-menu deletion targets
// ============================================================================
export const WORKFLOW_DELETE_SCOPES = {
  LINEAGE: "lineage",
  RUN: "run",
} as const;

export type WorkflowDeleteScope =
  (typeof WORKFLOW_DELETE_SCOPES)[keyof typeof WORKFLOW_DELETE_SCOPES];

/**
 * Typed outcomes a `WORKFLOW_ACTION_FAILED` can carry beside its text, so the
 * dashboard can tell an expected outcome from an error.
 */
export const WORKFLOW_ACTION_FAILURE_REASONS = {
  /**
   * The addressed run (or its whole workflow) was deleted. A link into it,
   * such as a sub-workflow step's link to its child run, is stale, not broken.
   */
  RUN_UNAVAILABLE: "runUnavailable",
} as const;

export type WorkflowActionFailureReason =
  (typeof WORKFLOW_ACTION_FAILURE_REASONS)[keyof typeof WORKFLOW_ACTION_FAILURE_REASONS];

/** What the dashboard says when a link leads to a deleted run. */
export const RUN_UNAVAILABLE_NOTICES = {
  RUN: "This run was deleted and is no longer available.",
  WORKFLOW: "This run's workflow was deleted and is no longer available.",
} as const;

export const WORKTREE_MANAGEMENT_ACTIONS = {
  REMOVE: "remove",
  FORCE_REMOVE: "force-remove",
  PRUNE: "prune",
  REPAIR: "repair",
  CLEANUP_BRANCH: "cleanup-branch",
} as const;

export type WorktreeManagementAction =
  (typeof WORKTREE_MANAGEMENT_ACTIONS)[keyof typeof WORKTREE_MANAGEMENT_ACTIONS];

export const EXECUTION_MODES = {
  INTERACTIVE: "interactive",
  HEADLESS: "headless",
} as const;

export const HEADLESS_SOURCE_MODES = {
  STDOUT: "stdout",
  LOG: "log",
} as const;

export type HeadlessSourceMode =
  (typeof HEADLESS_SOURCE_MODES)[keyof typeof HEADLESS_SOURCE_MODES];

/** How a headless harness launch hands the prompt to the CLI. */
export const HEADLESS_PROMPT_DELIVERIES = {
  /** The prompt is an argv element placed by `buildHeadlessArgs()`. */
  ARGUMENT: "argument",
  /** The prompt is written to the process's stdin, which is then closed. */
  STDIN: "stdin",
} as const;

export type HeadlessPromptDelivery =
  (typeof HEADLESS_PROMPT_DELIVERIES)[keyof typeof HEADLESS_PROMPT_DELIVERIES];

/** How a message sent during a headless turn is delivered. */
export const HEADLESS_STEER_DELIVERIES = {
  INJECT: "inject",
  QUEUE: "queue",
} as const;

export type HeadlessSteerDelivery =
  (typeof HEADLESS_STEER_DELIVERIES)[keyof typeof HEADLESS_STEER_DELIVERIES];

export const APPROVAL_DECISIONS = {
  ALLOW_ONCE: "allow-once",
  DENY: "deny",
} as const;

export type ApprovalDecision =
  (typeof APPROVAL_DECISIONS)[keyof typeof APPROVAL_DECISIONS];

export const HEADLESS_APPROVAL_POLICIES = {
  DENY: "deny",
  ASK: "ask",
} as const;

export type HeadlessApprovalPolicy =
  (typeof HEADLESS_APPROVAL_POLICIES)[keyof typeof HEADLESS_APPROVAL_POLICIES];

export const HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC = 60;
export const HEADLESS_APPROVAL_MIN_TIMEOUT_MS = 1_000;
export const HEADLESS_APPROVAL_MAX_TIMEOUT_SEC = 600;
export const HEADLESS_APPROVAL_MAX_TIMEOUT_MS =
  HEADLESS_APPROVAL_MAX_TIMEOUT_SEC * 1_000;

export const HEADLESS_CONTROL_OBSERVATION_KINDS = {
  APPROVAL_REQUEST: "approval-request",
  MODEL_QUESTION: "model-question",
  TURN_END: "turn-end",
} as const;

export type HeadlessControlObservationKind =
  (typeof HEADLESS_CONTROL_OBSERVATION_KINDS)[keyof typeof HEADLESS_CONTROL_OBSERVATION_KINDS];

/** User-facing explanation returned when a headless step requests approval. */
export const HEADLESS_APPROVAL_DENIAL_MESSAGE =
  "ctrlyoke: this headless step cannot ask for approval. Add an allow rule to `toolPermissions` or run the step interactively.";
export const HEADLESS_APPROVAL_NO_DASHBOARD_MESSAGE =
  "ctrlyoke: no dashboard is connected to approve this tool, so it was denied.";
export const HEADLESS_APPROVAL_PUBLISH_FAILURE_MESSAGE =
  "ctrlyoke: the dashboard could not display this approval request, so the tool was denied.";
export const HEADLESS_APPROVAL_TIMEOUT_MESSAGE =
  "ctrlyoke: nobody answered this approval request before it timed out, so the tool was denied.";
export const HEADLESS_APPROVAL_SESSION_CLOSED_MESSAGE =
  "ctrlyoke: the headless session ended before this approval request was answered, so the tool was denied.";
export const HEADLESS_MODEL_QUESTION_DENIAL_MESSAGE =
  "ctrlyoke: model questions are not supported in headless approval requests; answer the question in the prompt and run the step again.";

export const CONTEXT_RESOLUTION_FAILURE_MODES = {
  WARN: "warn",
  FAIL: "fail",
} as const;

export type ContextResolutionFailureMode =
  (typeof CONTEXT_RESOLUTION_FAILURE_MODES)[keyof typeof CONTEXT_RESOLUTION_FAILURE_MODES];

export type ExecutionMode =
  (typeof EXECUTION_MODES)[keyof typeof EXECUTION_MODES];

export const CTRLYOKE_MCP_MODES = {
  NATIVE: "native",
  SKILL: "skill",
} as const;

export type CtrlYokeMcpMode =
  (typeof CTRLYOKE_MCP_MODES)[keyof typeof CTRLYOKE_MCP_MODES];

/**
 * How a commit message generation run hands its message back to ctrlyoke.
 * Every channel ends with the message in the same output file.
 * - `mcp-tool`: the `submit_commit_message` tool on the attached MCP server.
 * - `file`: the harness writes the output file itself, allowed by a rule
 *   scoped to that one file (harnesses with `allowsSingleFileWrite`).
 * - `skill-command`: the commit-message skill's `ctrlyoke-mcp` shell
 *   command, for harnesses that cannot scope a write to one file.
 */
export const COMMIT_SUBMISSION_CHANNELS = {
  MCP_TOOL: "mcp-tool",
  FILE: "file",
  SKILL_COMMAND: "skill-command",
} as const;

export type CommitSubmissionChannel =
  (typeof COMMIT_SUBMISSION_CHANNELS)[keyof typeof COMMIT_SUBMISSION_CHANNELS];

/** Selector-only choice for the workflow value `worktree: false`. */
export const WORKTREE_MODE_SELECTIONS = {
  /** No `worktree` key: an inline sub-workflow child runs in its parent's checkout (D4a). */
  INHERIT: "inherit",
  NONE: "none",
  MANAGED: "managed",
  NAMED: "named",
} as const;

export const EXECUTION_MODE_HELP_TEXT =
  "Interactive spawns a live terminal you can steer; headless runs in the background with output in the Output panel. Pre- and end-condition scripts always run headless. With terminal reuse on, inserting a headless step between interactive steps retires and respawns the PTY, so TUI continuity is lost across that boundary.";

export const TRUSTED_ROOTS_MODES = {
  INHERIT: "inherit",
  NONE: "none",
  CUSTOM: "custom",
} as const;

export const WORKTREE_KEEP_HELP_TEXT =
  "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch — ignored files such as `node_modules` are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run.";

// ============================================================================
// MODEL OPTION VALUES - Sentinels used by model option lists
// ============================================================================
export const MODEL_OPTION_VALUES = {
  NONE: "none",
} as const;

/**
 * Labels for the `none` model option. Every harness defaults to it (see
 * `DEFAULT_MODELS`), so a first-time user sees it in every model picker; the
 * label and description say it means "the harness picks", not "no model".
 * `SHORT` is for places that wrap the label, such as `Inherit (…)` and the
 * footer quick picker.
 */
export const MODEL_NONE_LABELS = {
  ...HARNESS_DEFAULT_NONE_LABELS,
  DESCRIPTION: "No model flag is passed",
} as const;

/** The `none` entry that leads every harness's model option list. */
export const MODEL_NONE_OPTION = {
  value: MODEL_OPTION_VALUES.NONE,
  label: MODEL_NONE_LABELS.OPTION,
  description: MODEL_NONE_LABELS.DESCRIPTION,
} as const;

// ============================================================================
// DEFAULT MODELS - The model a harness runs when neither the step, the
// workflow nor `defaults.models` names one. `CTRLYOKE_SETTINGS_DEFAULTS`
// derives `defaults.models` from this.
//
// Every harness defaults to `none`: no `--model`, so the CLI uses its own
// configured default, which is always valid for the user's account. A pinned
// id goes stale as vendors retire models (Copilot stopped serving
// `claude-sonnet-4.6` while still listing it), and every user who never chose
// a model then fails. These are recommendations, not part of the settings
// schema contract, so changing one needs a CHANGELOG "Changed" entry but no
// schema bump.
// ============================================================================
export const DEFAULT_MODELS = {
  [HARNESS_IDS.COPILOT_CLI]: MODEL_OPTION_VALUES.NONE,
  [HARNESS_IDS.CLAUDE_CLI]: MODEL_OPTION_VALUES.NONE,
  [HARNESS_IDS.CODEX_CLI]: MODEL_OPTION_VALUES.NONE,
  [HARNESS_IDS.OPENCODE_CLI]: MODEL_OPTION_VALUES.NONE,
  [HARNESS_IDS.QWEN_CLI]: MODEL_OPTION_VALUES.NONE,
  [HARNESS_IDS.ANTIGRAVITY_CLI]: MODEL_OPTION_VALUES.NONE,
} as const satisfies Record<HarnessId, string>;

// ============================================================================
// CLI MODEL OPTION LISTS - Derived from ModelConstants (single source of truth)
// Each list leads with `MODEL_NONE_OPTION` for the settings UI.
// ============================================================================
export const CLAUDE_CLI_MODELS = [
  MODEL_NONE_OPTION,
  ...MC_CLAUDE_CLI_MODELS.map((id) => ({
    value: id,
    label: CLAUDE_CLI_MODEL_LABELS[id] ?? id,
  })),
];

export const CODEX_CLI_MODELS = [
  MODEL_NONE_OPTION,
  ...MC_CODEX_CLI_MODELS.map((id) => ({
    value: id,
    label: CODEX_CLI_MODEL_LABELS[id] ?? id,
  })),
];

export const ANTIGRAVITY_CLI_MODELS = [
  MODEL_NONE_OPTION,
  ...antigravityFamilyModelOptions(
    MC_ANTIGRAVITY_CLI_MODELS,
    (id) => ANTIGRAVITY_CLI_MODEL_LABELS[id] ?? id
  ),
];

// ============================================================================
// HARNESS STATUS STRINGS - Status values for harness availability
// ============================================================================
export const HARNESS_STATUS_STRINGS = {
  CHECKING: "checking",
  AVAILABLE: "available",
  UNAVAILABLE: "unavailable",
} as const;

/**
 * Where a detected harness CLI version sits against that harness's
 * `HarnessConfig.versionPolicy`. `BELOW_MINIMUM` only warns (and is repeated in
 * a failure message): ctrlyoke never refuses to launch a CLI over its version.
 * `UNKNOWN` means the CLI answered but its version could not be parsed. There
 * is no status for "older than the version ctrlyoke was tested with".
 */
export const HARNESS_VERSION_STATUSES = {
  SUPPORTED: "supported",
  BELOW_MINIMUM: "below-minimum",
  UNKNOWN: "unknown",
} as const;

// ============================================================================
// QUEUE POSITION - Position values for appending prompts to queue
// ============================================================================
export const QUEUE_POSITION = {
  NEXT: "next", // Insert after current prompt (paused/running with remaining prompts)
  END: "end", // Insert at end of queue (normal priority)
  BEFORE_CURRENT: "beforeCurrent", // Insert before current prompt (stopped/idle with prompts)
  PARALLEL_WITH_CURRENT: "parallelWithCurrent", // Append to the live group containing current
} as const;

/** Whether a wire value names a {@link QUEUE_POSITION}. */
export function isQueuePosition(value: unknown): value is QueuePosition {
  return (Object.values(QUEUE_POSITION) as unknown[]).includes(value);
}

/**
 * How `APPEND_FILE` adds a workflow file to a workflow: `steps` splices the
 * file's steps into the run, `subWorkflow` appends one workflow step that
 * runs the file as a child run.
 */
export const APPEND_MODES = {
  STEPS: "steps",
  SUB_WORKFLOW: "subWorkflow",
} as const;

export type AppendMode = (typeof APPEND_MODES)[keyof typeof APPEND_MODES];

/** Whether a wire value names an {@link APPEND_MODES} value. */
export function isAppendMode(value: unknown): value is AppendMode {
  return (Object.values(APPEND_MODES) as unknown[]).includes(value);
}

/**
 * Why a steps append cannot take `parallelWithCurrent`: only one workflow
 * step can join the running step, and a steps append splices many.
 */
export const STEPS_PARALLEL_APPEND_REFUSAL =
  "Only a workflow queued as a sub-workflow can run alongside the current step; nothing was queued.";

/**
 * Resolve the array index a queue position splices at, given the execution head
 * and the current step count. Single source for every append path — the
 * in-memory queue, the dashboard queue operation, and the cross-process run
 * continuation transaction — so
 * `next`/`beforeCurrent`/`end`/`parallelWithCurrent` cannot drift apart.
 * `next` remains an ordinary insertion even when it falls inside a live group;
 * only `parallelWithCurrent` resolves to that group's end.
 */
export function resolveQueueInsertIndex(
  position: QueuePosition,
  currentIndex: number,
  stepCount: number,
  parallelGroups?: readonly ParallelGroupDefinition[]
): number {
  switch (position) {
    case QUEUE_POSITION.NEXT:
      return Math.min(Math.max(currentIndex + 1, 0), stepCount);
    case QUEUE_POSITION.BEFORE_CURRENT:
      return Math.min(Math.max(currentIndex, 0), stepCount);
    case QUEUE_POSITION.PARALLEL_WITH_CURRENT: {
      const currentGroup = parallelGroups?.find(
        (group) =>
          currentIndex >= group.startIndex && currentIndex <= group.endIndex
      );
      return Math.min(
        Math.max(
          currentGroup ? currentGroup.endIndex + 1 : currentIndex + 1,
          0
        ),
        stepCount
      );
    }
    default:
      return stepCount;
  }
}

// ============================================================================
// EDITOR TARGET KINDS - Selection target kinds for the prompt editor
// ============================================================================
export const EDITOR_TARGET_KINDS = {
  NEW_PROMPT: "newPrompt",
  /** A step preset's step opened in the editor (Edit step on a preset). */
  PRESET: "preset",
} as const;

// ============================================================================
// STEER ORIGIN KINDS - Where a steer message came from, echoed back on failure
// ============================================================================
export const STEER_ORIGIN_KINDS = {
  /** A queued step sent through its context menu's Send as Steer. */
  QUEUED_STEP: "queuedStep",
} as const;

// ============================================================================
// PROMPT HISTORY KINDS - How a Recent Prompts entry left the prompt editor
// ============================================================================
export const PROMPT_HISTORY_KINDS = {
  /** Run or queued as a step, here or in a new workflow. */
  SENT: "sent",
  /** Sent as a steer message to a live session. */
  STEER: "steer",
  /** Unsent text the editor replaced (loading a recent prompt, Move to Editor). */
  DRAFT: "draft",
} as const;
export type PromptHistoryKind =
  (typeof PROMPT_HISTORY_KINDS)[keyof typeof PROMPT_HISTORY_KINDS];

// ============================================================================
// PROMPT EDITOR INSERT MODES - How external reference insertions are applied
// ============================================================================
export const PROMPT_EDITOR_INSERT_MODES = {
  INSERT: "insert",
  APPEND: "append",
} as const;

// ============================================================================
// EDITOR PLACEHOLDER TEXT - Shared placeholder strings for CodeMirrorEditor
// ============================================================================
export const EMPTY_STEP_LABELS = {
  PROMPT: "Empty prompt",
  SCRIPT: "Empty script",
} as const;

export const EDITOR_PLACEHOLDER_TEXT = {
  EMPTY_PROMPT: "Write a prompt…",
  EMPTY_SCRIPT: "Enter a command…",
  /** Base hint for generic CodeMirror editors, including scripts and files. */
  DEFAULT_FALLBACK:
    "Use @ for files/folders, # for selections/symbols, ~ for git changes, $ for prior context, / for skills and mcps",
  /** The VS Code panel only receives file drops while Shift is held. */
  DROP_FILES_HINT: (isStandalone: boolean) =>
    `${isStandalone ? "Drop" : "Shift+drop"} files to reference them.`,
  /** Base hint shown in all prompt editors. */
  DEFAULT: (isStandalone: boolean) =>
    `${EDITOR_PLACEHOLDER_TEXT.DEFAULT_FALLBACK}. ${EDITOR_PLACEHOLDER_TEXT.DROP_FILES_HINT(isStandalone)}`,
  /** Extended hint for the Final Step editor, explaining its loop-back behavior. */
  FINAL_PROMPT: (isStandalone: boolean) =>
    `${EDITOR_PLACEHOLDER_TEXT.DEFAULT(isStandalone)}\n\nNote: The Final Step runs after all other prompts complete. If it appends new prompts, it will run again once those finish.`,
  WITH_DROP_FILES_HINT: (placeholder: string, isStandalone: boolean) =>
    `${placeholder} ${EDITOR_PLACEHOLDER_TEXT.DROP_FILES_HINT(isStandalone)}`,
  BULK_PROMPTS: (count: number) =>
    `${count} prompts selected — use the prompt properties drawer to change the properties for all selected prompts`,
  BULK_STEPS: (count: number) =>
    `${count} steps selected — color, enable/disable, reorder and delete apply to all selected steps. Select only prompts to edit prompt properties.`,
  BULK_LOCKED: (count: number) =>
    `${count} steps selected — cannot edit properties for completed or running steps. Remove them from the selection to edit properties. Color can still be changed.`,
} as const;

/** Tooltips for controls disabled by a multi-step selection's capabilities. */
export const BULK_EDIT_DISABLED_REASONS = {
  LOCKED_STEPS:
    "Cannot edit properties for completed or running steps. Remove them from the selection to edit properties.",
  PROMPTS_ONLY: "Select only prompt steps to edit prompt properties.",
  HARNESS_REQUIRED:
    "Set a harness to change the model for all selected prompts.",
  NO_EDITABLE_CHANGE: "Make an editable change before updating",
} as const;

// ============================================================================
// IMAGE PASTE - Shared contract for clipboard-image paste support
// Single-sourced so the webview paste handler (pre-check) and the extension
// host save handler (validation) agree on accepted types and limits.
// ============================================================================

/** Maximum size of a source-checkout artifact copied into an execution checkout (32 MB). */
export const MAX_SOURCE_RUNTIME_ARTIFACT_COPY_BYTES = 32 * 1024 * 1024;

/** Accepted clipboard image MIME types → on-disk file extension. */
export const PASTED_IMAGE_MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** Maximum size (in bytes) of a pasted image accepted for save (15 MB). */
export const MAX_PASTED_IMAGE_BYTES = 15 * 1024 * 1024;

/**
 * Host-side dropped-file copies use this ceiling because worktree runs copy
 * ignored attachments only up to the source runtime artifact size.
 */
export const MAX_DROPPED_FILE_COPY_BYTES =
  MAX_SOURCE_RUNTIME_ARTIFACT_COPY_BYTES;

/**
 * Maximum UTF-8 size retained in an output snapshot (15 MB), shared with
 * pasted images so attachment handling has one predictable size ceiling.
 */
export const MAX_OUTPUT_SNAPSHOT_BYTES = MAX_PASTED_IMAGE_BYTES;

/** Maximum UTF-8 content size captured for workspace and undo diffs (512 KB). */
export const MAX_CONTENT_SIZE = 512 * 1024;

/**
 * Maximum UTF-8 size of one `#selection`/`#sym` excerpt embedded in a prompt
 * (4 MB, roughly a million tokens — more than any harness's context window).
 * Bounds what is attached, not where in the file the range may sit: ranges in
 * larger files are streamed and only the requested lines are retained.
 */
export const MAX_EXCERPT_BYTES = 4 * 1024 * 1024;

/**
 * Rough token-length heuristic (OpenAI's documented "~4 characters per token
 * for English text" rule of thumb) used wherever a file/content is too large
 * to tokenize exactly without risking a single huge allocation. Single-sourced
 * so `FileTokenEstimator` and `PromptFileSplitter`'s tokenizer-failure fallback
 * agree on the same approximation.
 */
export const ESTIMATED_CHARS_PER_TOKEN = 4;

/** One root block encloses generated sections in opted-in headless prompts. */
export const INLINE_GENERATED_PROMPT_ROOT_TAG = "ctrlyokePrompt";
export const INLINE_GENERATED_PROMPT_USER_SECTION_TAG = "userPrompt";

/** Keep inline prompts below the stdin and practical model-context budgets. */
export const MAX_INLINE_GENERATED_PROMPT_CHARS =
  100_000 * ESTIMATED_CHARS_PER_TOKEN;

/** File extensions rendered as inline thumbnails in the output pane. */
export const IMAGE_REF_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
] as const;

export const WORKSPACE_MEDIA_KINDS = {
  IMAGE: "image",
  VIDEO: "video",
  AUDIO: "audio",
  PDF: "pdf",
} as const;

export type WorkspaceMediaKind =
  (typeof WORKSPACE_MEDIA_KINDS)[keyof typeof WORKSPACE_MEDIA_KINDS];

export const WORKSPACE_MEDIA_GIT_INDEX_REF = ":";

export interface WorkspaceMediaInfo {
  mediaKind: WorkspaceMediaKind;
  mimeType: string;
}

const IMAGE_WORKSPACE_MEDIA_INFO = Object.fromEntries(
  IMAGE_REF_EXTENSIONS.map((extension) => [
    extension,
    {
      mediaKind: WORKSPACE_MEDIA_KINDS.IMAGE,
      mimeType: imageExtensionToMimeType(extension)!,
    },
  ])
) as Record<(typeof IMAGE_REF_EXTENSIONS)[number], WorkspaceMediaInfo>;

/** The raw workspace viewer's allowlisted extension and response MIME table. */
export const WORKSPACE_MEDIA_INFO_BY_EXTENSION: Readonly<
  Record<string, WorkspaceMediaInfo>
> = {
  ...IMAGE_WORKSPACE_MEDIA_INFO,
  mp4: { mediaKind: WORKSPACE_MEDIA_KINDS.VIDEO, mimeType: "video/mp4" },
  m4v: { mediaKind: WORKSPACE_MEDIA_KINDS.VIDEO, mimeType: "video/mp4" },
  webm: { mediaKind: WORKSPACE_MEDIA_KINDS.VIDEO, mimeType: "video/webm" },
  ogv: { mediaKind: WORKSPACE_MEDIA_KINDS.VIDEO, mimeType: "video/ogg" },
  mov: {
    mediaKind: WORKSPACE_MEDIA_KINDS.VIDEO,
    mimeType: "video/quicktime",
  },
  mp3: { mediaKind: WORKSPACE_MEDIA_KINDS.AUDIO, mimeType: "audio/mpeg" },
  m4a: { mediaKind: WORKSPACE_MEDIA_KINDS.AUDIO, mimeType: "audio/mp4" },
  aac: { mediaKind: WORKSPACE_MEDIA_KINDS.AUDIO, mimeType: "audio/aac" },
  wav: { mediaKind: WORKSPACE_MEDIA_KINDS.AUDIO, mimeType: "audio/wav" },
  flac: { mediaKind: WORKSPACE_MEDIA_KINDS.AUDIO, mimeType: "audio/flac" },
  ogg: { mediaKind: WORKSPACE_MEDIA_KINDS.AUDIO, mimeType: "audio/ogg" },
  oga: { mediaKind: WORKSPACE_MEDIA_KINDS.AUDIO, mimeType: "audio/ogg" },
  opus: { mediaKind: WORKSPACE_MEDIA_KINDS.AUDIO, mimeType: "audio/ogg" },
  pdf: { mediaKind: WORKSPACE_MEDIA_KINDS.PDF, mimeType: "application/pdf" },
};

export function workspaceMediaInfoForPath(
  filePath: string
): WorkspaceMediaInfo | undefined {
  const match = /\.([a-z0-9]+)$/i.exec(filePath);
  if (!match) return undefined;
  const extension = match[1].toLowerCase();
  // Own keys only: an inherited member such as `constructor` must never pass
  // the raw route's allowlist.
  return Object.prototype.hasOwnProperty.call(
    WORKSPACE_MEDIA_INFO_BY_EXTENSION,
    extension
  )
    ? WORKSPACE_MEDIA_INFO_BY_EXTENSION[extension]
    : undefined;
}

/** Placeholder inserted at the cursor while a pasted image saves asynchronously. */
export const PASTING_IMAGE_PLACEHOLDER = "[Pasting image…]";

/** Placeholder inserted at the drop point while a dropped file is attached. */
export const ATTACHING_FILE_PLACEHOLDER = "[Attaching file…]";

/** Placeholder inserted at the cursor while an output snapshot saves asynchronously. */
export const CAPTURING_OUTPUT_PLACEHOLDER = "[Capturing output…]";

/** Connected time before an unanswered attachment request is given up. */
export const PENDING_ATTACHMENT_TIMEOUT_MS = 5 * 60_000;

/** Milliseconds before an unanswered prompt-file conversion reports that it is still pending. */
export const PROMPT_FILE_CONVERSION_TIMEOUT_MS = 30_000;

/**
 * Map a clipboard MIME type to its on-disk extension, or `undefined` if the
 * type is not an accepted image type.
 */
export function mimeTypeToImageExtension(
  mimeType: string | undefined
): string | undefined {
  if (!mimeType) {
    return undefined;
  }
  return PASTED_IMAGE_MIME_EXTENSIONS[mimeType.toLowerCase()];
}

/**
 * Map an on-disk image extension (no leading dot) to its MIME type, for
 * building `data:` URIs when serving a thumbnail to a client that can't load a
 * `vscode-webview://` resource URI (i.e. the hosted browser dashboard).
 */
export function imageExtensionToMimeType(
  extension: string
): string | undefined {
  switch (extension.toLowerCase()) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    default:
      return undefined;
  }
}

/** True if a file path's extension is one rendered as an inline image thumbnail. */
export function isImageRefPath(filePath: string): boolean {
  const match = /\.([a-z0-9]+)$/i.exec(filePath);
  if (!match) {
    return false;
  }
  const ext = match[1].toLowerCase();
  return (IMAGE_REF_EXTENSIONS as readonly string[]).includes(ext);
}

// ============================================================================
// WORKFLOW ATTEMPT STATUS - Step-level attempt status values
// Tracks the lifecycle of a single execution attempt within WorkflowStateMachine.
// ============================================================================
export const WORKFLOW_ATTEMPT_STATUS = {
  RUNNING: "running",
  RETRYING: "retrying",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
} as const;

export type WorkflowAttemptStatus =
  (typeof WORKFLOW_ATTEMPT_STATUS)[keyof typeof WORKFLOW_ATTEMPT_STATUS];

// ============================================================================
// PROMPT TERMINAL STATUS - Terminal (final) state values for prompt runtime
// Subset of STEP_STATUS values; absent or COMPLETED means successful completion.
// Used to restore correct visual status after a working file reload.
// ============================================================================
export const PROMPT_TERMINAL_STATUS = {
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  FAILED: "failed",
  SKIPPED: "skipped",
  NO_TURN_STARTED: NO_TURN_STARTED_STATUS,
} as const;

export type PromptTerminalStatus =
  (typeof PROMPT_TERMINAL_STATUS)[keyof typeof PROMPT_TERMINAL_STATUS];

/** What a caller asks `RunContinuationService.validateContinuationTarget` to allow. */
export const RUN_CONTINUATION_ACTIONS = {
  RERUN: "re-run",
  APPEND: "append",
  CONTINUE: "continue",
  EDIT: "edit",
} as const;

export type RunContinuationAction =
  (typeof RUN_CONTINUATION_ACTIONS)[keyof typeof RUN_CONTINUATION_ACTIONS];

/** Identifies who initiated cancellation of a child workflow run. */
export const SUB_WORKFLOW_CANCELLATION_SOURCES = {
  PARENT: "parent",
  CHILD: "child",
} as const;

export type SubWorkflowCancellationSource =
  (typeof SUB_WORKFLOW_CANCELLATION_SOURCES)[keyof typeof SUB_WORKFLOW_CANCELLATION_SOURCES];

const PROMPT_TERMINAL_STATUSES: ReadonlySet<string> = new Set(
  Object.values(PROMPT_TERMINAL_STATUS)
);

export function isTerminalStepStatus(
  status: unknown
): status is PromptTerminalStatus {
  return typeof status === "string" && PROMPT_TERMINAL_STATUSES.has(status);
}

export function stepStatusForCompletedRuntime(
  terminalStatus: unknown
): StepStatus {
  switch (terminalStatus) {
    case PROMPT_TERMINAL_STATUS.SKIPPED:
      return STEP_STATUS.SKIPPED;
    case PROMPT_TERMINAL_STATUS.CANCELLED:
      return STEP_STATUS.CANCELLED;
    case PROMPT_TERMINAL_STATUS.FAILED:
      return STEP_STATUS.FAILED;
    case PROMPT_TERMINAL_STATUS.NO_TURN_STARTED:
      return STEP_STATUS.NO_TURN_STARTED;
    default:
      return STEP_STATUS.COMPLETED;
  }
}

/** Shared compact labels used by step badges and history status filters. */
export const PROMPT_TERMINAL_STATUS_LABELS: Record<
  PromptTerminalStatus,
  string
> = {
  [PROMPT_TERMINAL_STATUS.COMPLETED]: "Completed",
  [PROMPT_TERMINAL_STATUS.CANCELLED]: "Cancelled",
  [PROMPT_TERMINAL_STATUS.FAILED]: "Failed",
  [PROMPT_TERMINAL_STATUS.SKIPPED]: "Skipped",
  [PROMPT_TERMINAL_STATUS.NO_TURN_STARTED]: "No turn started",
};

/** Outcomes returned by the lock-held run-step dispatch claim. */
export const STEP_CLAIM_OUTCOMES = {
  CLAIMED: "claimed",
  MISSING: "missing",
  ALREADY_CLAIMED: "alreadyClaimed",
  TERMINAL: "terminal",
} as const;

export type StepClaimOutcome =
  (typeof STEP_CLAIM_OUTCOMES)[keyof typeof STEP_CLAIM_OUTCOMES];

// ============================================================================
// INTERACTIVE ABORT KINDS - Discriminant values for InteractiveAbortState
// Classifies why an interactive CLI execution was aborted.
// ============================================================================
export const INTERACTIVE_ABORT_KINDS = {
  USER_CANCELLED: "user-cancelled",
  PROCESS_EXITED: "process-exited",
} as const;

export type InteractiveAbortKind =
  (typeof INTERACTIVE_ABORT_KINDS)[keyof typeof INTERACTIVE_ABORT_KINDS];

// ============================================================================
// FAILURE KINDS - Structured classification for harness/session failures
// ============================================================================
export const FAILURE_KINDS = {
  USER_CANCELLED: "userCancelled",
  PROCESS_EXIT: "processExit",
  HARNESS_ERROR: "harnessError",
  HARNESS_NOT_INSTALLED: "harnessNotInstalled",
  SESSION_REJECTED: "sessionRejected",
  TIMEOUT: "timeout",
  UNKNOWN: "unknown",
} as const;

export type FailureKind = (typeof FAILURE_KINDS)[keyof typeof FAILURE_KINDS];

/**
 * Why a run ended, as `run`/`continue`/`append`/`rerun --json` and
 * `history runs --json` report it. Derived from the run's stored state, never
 * persisted (`RunEndReasonDerivation`).
 */
export const RUN_END_REASON_KINDS = {
  COMPLETED: "completed",
  STEP_FAILED: "stepFailed",
  END_CONDITION_FAILED: "endConditionFailed",
  HARNESS_QUOTA_EXHAUSTED: "harnessQuotaExhausted",
  HARNESS_ERROR: "harnessError",
  HARNESS_NOT_FOUND: "harnessNotFound",
  WORKTREE_SETUP: "worktreeSetup",
  WORKTREE_COLLISION: "worktreeCollision",
  INTERRUPTED: "interrupted",
  GUARDRAIL: "guardrail",
  /** The host's deactivation cancelled the run (`RUN_CANCEL_CAUSES.HOST_SHUTDOWN`). */
  HOST_SHUTDOWN: "hostShutdown",
  PAUSED: "paused",
  UNKNOWN: "unknown",
} as const;

export type RunEndReasonKind =
  (typeof RUN_END_REASON_KINDS)[keyof typeof RUN_END_REASON_KINDS];

/**
 * Why a run was cancelled, when something other than the user did it. Stored
 * as the optional `_runtime.cancelCause`; it lasts until the run next starts.
 */
export const RUN_CANCEL_CAUSES = {
  HOST_SHUTDOWN: "hostShutdown",
} as const;

export type RunCancelCause =
  (typeof RUN_CANCEL_CAUSES)[keyof typeof RUN_CANCEL_CAUSES];

/**
 * The text a failed end condition's message starts with. The handler builds
 * the message from these and `RunEndReasonDerivation` recognizes it by them.
 */
export const END_CONDITION_FAILURE_TEXT = {
  PREFIX: "End condition failed",
  VALIDATION_FAILED: "End condition validation failed.",
} as const;

/**
 * The text worktree failures are made of. `WorktreeManager` and
 * `WorktreeUtils` build their messages from these and
 * `RunEndReasonDerivation` recognizes the messages by them.
 */
export const WORKTREE_FAILURE_TEXT = {
  SETUP_FAILED: "Worktree setup failed",
  PATH_NOT_AVAILABLE: "Managed worktree path is not an available directory",
  PATH_COLLISION: "Managed worktree path collision",
  BRANCH_COLLISION: "Managed branch collision",
  HAS_GIT_OPERATION: "has a Git",
  HAS_UNCOMMITTED_CHANGES: "has uncommitted changes",
  NOW_HOLDS_BRANCH: "now holds branch",
} as const;

/**
 * Kinds of warning a run can finish with while still reporting success. A
 * warning never changes `success` or the exit code. Derived from the run's
 * timeline, never persisted on the run file (`RunWarningDerivation`).
 */
export const RUN_WARNING_KINDS = {
  /** The final step's last pass was refused when it tried to change the queue. */
  FINAL_STEP_QUEUEING_REFUSED: "finalStepQueueingRefused",
} as const;

export type RunWarningKind =
  (typeof RUN_WARNING_KINDS)[keyof typeof RUN_WARNING_KINDS];

/** Where a structured failure was detected. */
export const FAILURE_SOURCES = {
  HOOK: "hook",
  HEADLESS_PARSE: "headlessParse",
  PROCESS_EXIT: "processExit",
  SIGNAL: "signal",
  TIMEOUT: "timeout",
  SPAWN: "spawn",
  SESSION_LOG: "sessionLog",
} as const;

export type FailureSource =
  (typeof FAILURE_SOURCES)[keyof typeof FAILURE_SOURCES];

// ============================================================================
// TERMINAL SESSION STATUS - Status values for terminal sessions
// ============================================================================
export const TERMINAL_SESSION_STATUS = {
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
  /** ctrlyoke ended the process itself; its exit code carries no meaning. */
  STOPPED: "stopped",
} as const;

// ============================================================================
// TERMINAL END REASONS - Why ctrlyoke deliberately ended a PTY session
// ============================================================================
/**
 * Stamped on a PTY session *before* ctrlyoke kills it, so its exit resolves to
 * a status describing the intent rather than the exit code a killed or
 * Ctrl+C'd process happens to report (usually nonzero). A process that exits
 * with no reason recorded ended on its own.
 */
export const TERMINAL_END_REASONS = {
  /** The run/step was cancelled — Stop, a stop request, or parallel fail-fast. */
  STOPPED: "stopped",
  /**
   * Torn down after its work completed — end-of-run settlement, a released
   * parallel target, or `closeTerminalOnComplete`.
   */
  STEP_COMPLETE: "step-complete",
  /** Torn down so the run's managed worktree could be released. */
  WORKTREE_RELEASED: "worktree-released",
  /** Retired because a new process (fresh run, restart, handoff) replaces it. */
  SUPERSEDED: "superseded",
  /** Killed for exceeding its configured timeout — still a failure. */
  TIMED_OUT: "timed-out",
  /** Closed by the user, the workflow being disposed, or extension shutdown. */
  CLOSED: "closed",
} as const;

/** Footer labels shown on an ended terminal for each TERMINAL_END_REASONS value. */
export const TERMINAL_END_REASON_LABELS: Record<
  (typeof TERMINAL_END_REASONS)[keyof typeof TERMINAL_END_REASONS],
  string
> = {
  stopped: "Process stopped",
  "step-complete": "Process closed — step complete",
  "worktree-released": "Process closed — worktree released",
  superseded: "Process closed — replaced by a new session",
  "timed-out": "Process timed out",
  closed: "Process closed",
};

// ============================================================================
// SESSION KINDS - Kind values for terminal sessions
// ============================================================================
export const SESSION_KINDS = {
  AI_CLI: "ai-cli",
  SHELL: "shell",
} as const;

// ============================================================================
// SHELL TYPES - Executable names recognized when inferring a shell kind
// ============================================================================
export const SHELL_TYPES = {
  BASH: "bash",
  ZSH: "zsh",
  FISH: "fish",
  WSL: "wsl",
  NU: "nu",
  NUSHELL: "nushell",
  SH: "sh",
  DASH: "dash",
  KSH: "ksh",
  CMD: "cmd",
} as const;

// ============================================================================
// SHELL KINDS - Specific shell variant for SHELL sessions
// ============================================================================
export const SHELL_KINDS = {
  /** PowerShell 7+ (pwsh.exe) */
  PWSH: "pwsh",
  /** Windows PowerShell 5.1 fallback (powershell.exe) */
  POWERSHELL: "powershell",
  /** zsh */
  ZSH: SHELL_TYPES.ZSH,
  /** bash */
  BASH: SHELL_TYPES.BASH,
  /** POSIX sh / dash / ksh-style shells */
  SH: SHELL_TYPES.SH,
  /** fish shell */
  FISH: SHELL_TYPES.FISH,
  /** Windows Command Prompt */
  CMD: SHELL_TYPES.CMD,
  /** WSL launcher */
  WSL: SHELL_TYPES.WSL,
  /** Nushell */
  NUSHELL: SHELL_TYPES.NU,
} as const;

export type ShellKind = (typeof SHELL_KINDS)[keyof typeof SHELL_KINDS];

// ============================================================================
// TERMINAL SETTINGS - xterm.js option values
// ============================================================================
export const TERMINAL_CURSOR_STYLES = {
  BLOCK: "block",
  UNDERLINE: "underline",
  BAR: "bar",
} as const;

export const TERMINAL_MOBILE_CONTROL_BAR = {
  AUTO: "auto",
  ALWAYS: "always",
  NEVER: "never",
} as const;

/** Codex CLI `-s` values. `danger-full-access` is how ctrlyoke turns Codex's sandbox off. */
export const CODEX_SANDBOX_MODES = {
  READ_ONLY: SANDBOX_MODES.READ_ONLY,
  WORKSPACE_WRITE: SANDBOX_MODES.WORKSPACE_WRITE,
  DANGER_FULL_ACCESS: "danger-full-access",
} as const;

export type CodexSandboxMode =
  (typeof CODEX_SANDBOX_MODES)[keyof typeof CODEX_SANDBOX_MODES];

/** Whether a workspace rank is equal to or narrower than the user's rank. */
export function isRankNoWiderThan(
  order: readonly (string | readonly string[])[],
  workspace: unknown,
  user: unknown
): boolean {
  const rankOf = (value: unknown): number => {
    if (typeof value !== "string") return -1;
    return order.findIndex((rank) =>
      typeof rank === "string" ? rank === value : rank.includes(value)
    );
  };
  const workspaceRank = rankOf(workspace);
  const userRank = rankOf(user);
  return workspaceRank >= 0 && userRank >= 0 && workspaceRank <= userRank;
}

export type TerminalCursorStyle =
  (typeof TERMINAL_CURSOR_STYLES)[keyof typeof TERMINAL_CURSOR_STYLES];
export type TerminalMobileControlBar =
  (typeof TERMINAL_MOBILE_CONTROL_BAR)[keyof typeof TERMINAL_MOBILE_CONTROL_BAR];

// ============================================================================
// SESSION ID SENTINELS - Special sessionId values with reserved meanings
// ============================================================================
export const SESSION_ID_SENTINELS = {
  /**
   * Resume the session established by the most recent final step execution.
   * Works on any prompt (queue or finalStep phase): if a finalStep session
   * exists it is reused, otherwise a new session starts. Useful for workflows
   * where newly-appended queue prompts should continue the final step conversation.
   */
  FINAL_STEP: "finalStep",
} as const;

// ============================================================================
// PRIOR CONTEXT KEYWORDS - User-facing values for the priorContext field
// ============================================================================
export const PRIOR_CONTEXT_KEYWORDS = {
  ALL: "all",
  PREVIOUS: "previous",
  NONE: "none",
  /** All outputs from finalStep loop iterations. */
  FINAL_STEP_ALL: "finalStepAll",
  /** Most recent output from the finalStep loop. */
  FINAL_STEP_PREVIOUS: "finalStepPrevious",
} as const;

export const PRIOR_CONTEXT_REFERENCE_KINDS = {
  PREVIOUS: PRIOR_CONTEXT_KEYWORDS.PREVIOUS,
  ALL: PRIOR_CONTEXT_KEYWORDS.ALL,
  FINAL_STEP: "finalStep",
  ALL_FINAL_STEP: "allFinalStep",
  STEP: "step",
} as const;

export type PriorContextReferenceKind =
  (typeof PRIOR_CONTEXT_REFERENCE_KINDS)[keyof typeof PRIOR_CONTEXT_REFERENCE_KINDS];

/**
 * Whose output a prior-context reference reads. `parent:` in front of a kind
 * (`$parent:previous`) addresses the workflow that launched this one; every
 * unscoped reference reads this run's own steps.
 */
export const PRIOR_CONTEXT_SCOPES = {
  LOCAL: "local",
  PARENT: "parent",
} as const;

export type PriorContextScope =
  (typeof PRIOR_CONTEXT_SCOPES)[keyof typeof PRIOR_CONTEXT_SCOPES];

/** The token segment (`$parent:previous`) and `priorContext` key (`{ parent: … }`) of the parent scope. */
export const PRIOR_CONTEXT_PARENT_KEY = "parent";

/**
 * Raised at dispatch when a step reads its parent's output (`$parent:…` or
 * `priorContext: { parent }`) but this run has no verifiable record of what
 * its parent looked like at launch: a run launched before launch contexts
 * existed, or a parent run that no longer exists. Never falls back to the
 * parent's latest run.
 */
export const PARENT_OUTPUT_UNAVAILABLE_MESSAGE =
  "Parent output is unavailable: this run has no recorded view of its parent workflow at launch, or the parent run no longer exists";

/** Raised at dispatch when a run with no parent reads `$parent:…` or `priorContext: { parent }`. */
export const PARENT_OUTPUT_PARENTLESS_MESSAGE =
  "this workflow was not started by a parent workflow";

/** Test lineages are not available as addressed prior-context sources. */
export const PRIOR_CONTEXT_TEST_LINEAGE_MESSAGE =
  "A Test run cannot be used as a prior-context workflow source";

/**
 * Raised at dispatch when an explicit parent step number is outside what the
 * launching step could see (zero, beyond the parent's earlier steps, or a
 * step in the launcher's own parallel group). `{numbers}` lists the offending
 * 1-based numbers and `{visible}` how many parent steps were visible.
 */
export const PARENT_OUTPUT_INDEX_ERROR_TEMPLATE =
  "Parent step {numbers} is not visible to this workflow: only parent steps 1-{visible} finished before it was launched";

/** Same, when no parent step finished before the launch. */
export const PARENT_OUTPUT_INDEX_ERROR_NONE_TEMPLATE =
  "Parent step {numbers} is not visible to this workflow: no parent step finished before it was launched";

/** Shown in place of a preview for a `$parent:` token, whose output exists only in the parent run. */
export const PARENT_OUTPUT_PREVIEW_NOTE =
  "resolved from the parent run when it runs";

/** Detail segment that follows the kind: `$previous:summary`, `$step:summary:1,3`. */
export const PRIOR_CONTEXT_SUMMARY_SEGMENT = ":summary";
export const PRIOR_CONTEXT_DETAILS = {
  FULL: "full",
  SUMMARY: "summary",
} as const;
export type PriorContextDetail =
  (typeof PRIOR_CONTEXT_DETAILS)[keyof typeof PRIOR_CONTEXT_DETAILS];

export const PRIOR_CONTEXT_SELECTION_MODES = {
  /** `{ previous: N }` — the last N outputs before the prompt. */
  PREVIOUS_COUNT: "previousCount",
  RUN: "run",
  CUSTOM: "custom",
  /** `{ parent: … }` — the launching workflow's output, edited in the file. */
  PARENT: PRIOR_CONTEXT_PARENT_KEY,
} as const;

export type PriorContextSelectionMode =
  (typeof PRIOR_CONTEXT_SELECTION_MODES)[keyof typeof PRIOR_CONTEXT_SELECTION_MODES];

export const PROPERTY_EDITOR_MODES = {
  INHERIT: "inherit",
  NONE: "none",
  CUSTOM: "custom",
} as const;

export type PropertyEditorMode =
  (typeof PROPERTY_EDITOR_MODES)[keyof typeof PROPERTY_EDITOR_MODES];

/** Tabs exposed by the global settings drawer. */
export const GLOBAL_SETTINGS_TABS = {
  GENERAL: "general",
  WORKFLOW: "workflow",
  TEMPLATES: "templates",
  EXECUTION: "execution",
  WORKTREES: "worktrees",
  TERMINAL: "terminal",
  STATUS_LINE: "statusline",
  COMMIT: "commit",
  SECRETS: "secrets",
  SERVER: "server",
  AGENT_SKILLS_MANAGER: "agentskillsmanager",
  MCP_MANAGER: "mcpmanager",
  LANGUAGE_SERVERS: "languageservers",
  NOTIFICATIONS: "notifications",
  STATS: "stats",
  ADVANCED: "advanced",
  LICENSE: "license",
  ABOUT: "about",
  DEVELOPER: "developer",
} as const;

export type GlobalSettingsTab =
  (typeof GLOBAL_SETTINGS_TABS)[keyof typeof GLOBAL_SETTINGS_TABS];

/** Text values used by the Resume Session dropdown. */
export const RESUME_SESSION_SELECTIONS = {
  YES: "yes",
  NO: "no",
} as const;

// ============================================================================
// CODEMIRROR EDITOR MODES - Context modes for the prompt editor
// ============================================================================
export const CODE_MIRROR_EDITOR_MODES = {
  PROMPT: "prompt",
  END_CONDITION: "endCondition",
} as const;

export type CodeMirrorEditorMode =
  (typeof CODE_MIRROR_EDITOR_MODES)[keyof typeof CODE_MIRROR_EDITOR_MODES];

// ============================================================================
// PROMPT DIAGNOSTICS - Codes and fields for the shared prompt-text lint rules
// ============================================================================
/** Prompt diagnostics share the runtime's severity scale. */
export type PromptDiagnosticSeverity =
  (typeof COMPATIBILITY_DIAGNOSTIC_SEVERITIES)[keyof typeof COMPATIBILITY_DIAGNOSTIC_SEVERITIES];
/** Severity set used by workflow document schema issues (no informational state). */
export type WorkflowDocumentIssueSeverity = Exclude<
  PromptDiagnosticSeverity,
  typeof COMPATIBILITY_DIAGNOSTIC_SEVERITIES.INFO
>;

// ============================================================================
// PRIOR CONTEXT ITEM TYPES - Discriminant for PriorContextItem.type
// ============================================================================
export const PRIOR_CONTEXT_ITEM_TYPES = {
  /** Item originates from the finalStep phase (not a queue prompt). */
  FINAL_STEP: "finalStep",
} as const;

// ============================================================================
// GIT CHANGE KINDS - Kind values for ~diff/~staged/~stash/~commit refs
// ============================================================================
export const GIT_CHANGE_KINDS = {
  COMMIT: "commit",
  DIFF: "diff",
  STAGED: "staged",
  STASH: "stash",
} as const;

/** Empty-state text for `~diff`, which includes unstaged working-tree changes. */
export const NO_UNSTAGED_CHANGES_MESSAGE =
  "No unstaged changes in working tree (staged changes are attached with ~staged).";

/** Codicon for each `~` git reference kind, shared by its completion item and chip. */
export const GIT_REFERENCE_ICONS = {
  [GIT_CHANGE_KINDS.COMMIT]: "git-commit",
  [GIT_CHANGE_KINDS.DIFF]: "git-branch-changes",
  [GIT_CHANGE_KINDS.STAGED]: "git-branch-staged-changes",
  [GIT_CHANGE_KINDS.STASH]: "git-stash",
} as const satisfies Record<GitChangeKind, string>;

// ============================================================================
// SCM FILE KINDS - Git source-control file status values
// ============================================================================
export const SCM_FILE_KINDS = {
  MODIFIED: "modified",
  ADDED: "added",
  DELETED: "deleted",
  RENAMED: "renamed",
  UNTRACKED: "untracked",
} as const;

export type ScmFileKind = (typeof SCM_FILE_KINDS)[keyof typeof SCM_FILE_KINDS];

// ============================================================================
// DIFF CHANGE TYPES - Normalized file change vocabulary for diff surfaces
// ============================================================================
export const DIFF_CHANGE_TYPES = {
  CREATED: "created",
  MODIFIED: "modified",
  DELETED: "deleted",
  RENAMED: "renamed",
} as const;

export type DiffChangeType =
  (typeof DIFF_CHANGE_TYPES)[keyof typeof DIFF_CHANGE_TYPES];

/** Line discriminants produced by the raw-content diff renderer. */
export const DIFF_LINE_TYPES = {
  ADDED: "added",
  REMOVED: "removed",
  CONTEXT: "context",
} as const;

export type DiffLineType =
  (typeof DIFF_LINE_TYPES)[keyof typeof DIFF_LINE_TYPES];

/** react-diff-view's file-level `DiffType` values. */
export const RDV_DIFF_TYPES = {
  ADD: "add",
  DELETE: "delete",
  MODIFY: "modify",
  RENAME: "rename",
  COPY: "copy",
} as const;

// ============================================================================
// FILE OPERATION KINDS - File-operation and prompt undo change discriminants
// ============================================================================
export const FILE_OPERATION_KINDS = {
  CREATED: DIFF_CHANGE_TYPES.CREATED,
  MODIFIED: DIFF_CHANGE_TYPES.MODIFIED,
  DELETED: DIFF_CHANGE_TYPES.DELETED,
} as const;

export type FileOperationKind =
  (typeof FILE_OPERATION_KINDS)[keyof typeof FILE_OPERATION_KINDS];

// ============================================================================
// THEME KINDS - Values of the ctrlyoke-forwarded --cy-color-theme-kind CSS var
// ============================================================================
export const THEME_KINDS = {
  LIGHT: "light",
  DARK: "dark",
  HIGH_CONTRAST: "high-contrast",
  HIGH_CONTRAST_LIGHT: "high-contrast-light",
} as const;

export type ThemeKind = (typeof THEME_KINDS)[keyof typeof THEME_KINDS];

/** Synthetic CSS custom property that carries the forwarded theme kind. */
export const THEME_KIND_CSS_VAR = "--cy-color-theme-kind";

export function isThemeKind(value: unknown): value is ThemeKind {
  return (Object.values(THEME_KINDS) as unknown[]).includes(value);
}

/** True for theme kinds painted on a light background. */
export function isLightThemeKind(kind: ThemeKind): boolean {
  return kind === THEME_KINDS.LIGHT || kind === THEME_KINDS.HIGH_CONTRAST_LIGHT;
}

/** Classes VS Code puts on a webview's `<body>` to signal the active theme. */
export const VSCODE_THEME_BODY_CLASSES = {
  LIGHT: "vscode-light",
  DARK: "vscode-dark",
  HIGH_CONTRAST: "vscode-high-contrast",
  HIGH_CONTRAST_LIGHT: "vscode-high-contrast-light",
} as const;

export type VsCodeThemeBodyClass =
  (typeof VSCODE_THEME_BODY_CLASSES)[keyof typeof VSCODE_THEME_BODY_CLASSES];

/**
 * The full body class set VS Code applies for each theme kind. High-contrast
 * light carries both high-contrast classes, and `globals.css` relies on its
 * `body.vscode-high-contrast-light` rules following `body.vscode-high-contrast`
 * so the light values win. The hosted server and standalone shim replay these
 * exact sets so the browser dashboard matches the VS Code webview.
 */
export const THEME_KIND_BODY_CLASSES: Readonly<
  Record<ThemeKind, readonly VsCodeThemeBodyClass[]>
> = {
  [THEME_KINDS.LIGHT]: [VSCODE_THEME_BODY_CLASSES.LIGHT],
  [THEME_KINDS.DARK]: [VSCODE_THEME_BODY_CLASSES.DARK],
  [THEME_KINDS.HIGH_CONTRAST]: [VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST],
  [THEME_KINDS.HIGH_CONTRAST_LIGHT]: [
    VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST,
    VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST_LIGHT,
  ],
};

/** User-selected color theme for the hosted dashboard server. */
export const SERVER_THEME_MODES = {
  AUTO: "auto",
  LIGHT: "light",
  DARK: "dark",
} as const;

export type ServerThemeMode =
  (typeof SERVER_THEME_MODES)[keyof typeof SERVER_THEME_MODES];

// ============================================================================
// APPLY PATCH FILE EDIT KINDS - Codex patch parser file-operation values
// ============================================================================
export const APPLY_PATCH_FILE_EDIT_KINDS = {
  ADD: "add",
  UPDATE: "update",
  DELETE: "delete",
} as const;

export type ApplyPatchFileEditKind =
  (typeof APPLY_PATCH_FILE_EDIT_KINDS)[keyof typeof APPLY_PATCH_FILE_EDIT_KINDS];

// ============================================================================
// DIFF PAYLOAD KINDS - Content shape for text/image/binary diff responses
// ============================================================================
export const DIFF_PAYLOAD_KINDS = {
  TEXT: "text",
  MEDIA: "media",
  BINARY: "binary",
  TOO_LARGE: "tooLarge",
} as const;

export type DiffPayloadKind =
  (typeof DIFF_PAYLOAD_KINDS)[keyof typeof DIFF_PAYLOAD_KINDS];

// ============================================================================
// DIFF FILE SOURCE KINDS - Render-source discriminants for diff file cards
// ============================================================================
export const DIFF_FILE_SOURCE_KINDS = {
  HUNKS: "hunks",
  PATCH: "patch",
  DEFERRED: "deferred",
} as const;

export type DiffFileSourceKind =
  (typeof DIFF_FILE_SOURCE_KINDS)[keyof typeof DIFF_FILE_SOURCE_KINDS];

// ============================================================================
// DIFF VIEW TYPES - Layout variants used by diff renderers and metrics
// ============================================================================
export const DIFF_VIEW_TYPES = {
  SPLIT: "split",
  UNIFIED: "unified",
} as const;

export type DiffViewType =
  (typeof DIFF_VIEW_TYPES)[keyof typeof DIFF_VIEW_TYPES];

// ============================================================================
// DIFF SIDES - Old/new sides of a rendered diff
// ============================================================================
export const DIFF_SIDES = {
  OLD: "old",
  NEW: "new",
} as const;

export type DiffSide = (typeof DIFF_SIDES)[keyof typeof DIFF_SIDES];

// ============================================================================
// DIFF TOKEN TYPES - Token discriminants emitted by react-diff-view
// ============================================================================
export const DIFF_TOKEN_TYPES = {
  MARK: "mark",
} as const;

export type DiffTokenType =
  (typeof DIFF_TOKEN_TYPES)[keyof typeof DIFF_TOKEN_TYPES];

/** Mark subtypes used by diff find highlighting. */
export const DIFF_MARK_TYPES = {
  FIND: "find",
  FIND_ACTIVE: "find-active",
} as const;

export type DiffMarkType =
  (typeof DIFF_MARK_TYPES)[keyof typeof DIFF_MARK_TYPES];

// ============================================================================
// DIFF FILE LIST ROW KINDS - Virtualized diff-list row discriminants
// ============================================================================
export const DIFF_FILE_LIST_ROW_KINDS = {
  SELECTION_SUMMARY: "selection-summary",
  GROUP_HEADING: "group-heading",
} as const;

export type DiffFileListRowKind =
  (typeof DIFF_FILE_LIST_ROW_KINDS)[keyof typeof DIFF_FILE_LIST_ROW_KINDS];

// ============================================================================
// CONTENT PREVIEW LANGUAGES - Transient modal export format discriminants
// ============================================================================
export const CONTENT_PREVIEW_LANGUAGES = {
  DIFF: "diff",
  JSON: "json",
  XML: "xml",
} as const;

export type ContentPreviewLanguage =
  (typeof CONTENT_PREVIEW_LANGUAGES)[keyof typeof CONTENT_PREVIEW_LANGUAGES];

// ============================================================================
// UNDO DIALOG SCOPE MODES - Scope discriminants for undo/redo dialogs
// ============================================================================
export const UNDO_DIALOG_SCOPE_MODES = {
  PROMPT: "prompt",
  SINGLE_FILE: "singleFile",
  WORKFLOW: "workflow",
} as const;

export type UndoDialogScopeMode =
  (typeof UNDO_DIALOG_SCOPE_MODES)[keyof typeof UNDO_DIALOG_SCOPE_MODES];

// ============================================================================
// UNDO DIALOG INTENTS - Whether the dialog is a viewer or an action sheet
// ============================================================================
export const UNDO_DIALOG_INTENTS = {
  VIEW: "view",
  ACT: "act",
} as const;

export type UndoDialogIntent =
  (typeof UNDO_DIALOG_INTENTS)[keyof typeof UNDO_DIALOG_INTENTS];

// ============================================================================
// STEP TYPES - Discriminant values for WorkflowStep union type
// ============================================================================
export const STEP_TYPES = {
  PROMPT: "prompt",
  SCRIPT: "script",
  WORKFLOW: "workflow",
} as const;

// ============================================================================
// CONDITION_ACTIONS - onPass/onFail action values for endCondition, preCondition, scriptStep
// ============================================================================
export const CONDITION_ACTIONS = {
  CONTINUE: "continue",
  STOP_WORKFLOW: "stopWorkflow",
  RETRY: "retry",
  SKIP_PROMPT: "skipPrompt",
} as const;

/** Values of a condition preset's `usedAs` field. */
export const CONDITION_PRESET_USED_AS = {
  END_CONDITION: "endCondition",
  PRE_CONDITION: "preCondition",
  ANY: "any",
} as const;

export type ConditionPresetUsedAs =
  (typeof CONDITION_PRESET_USED_AS)[keyof typeof CONDITION_PRESET_USED_AS];

/** Where a condition preset reference is being used. */
export const CONDITION_USE_SITES = {
  END_CONDITION: "endCondition",
  PRE_CONDITION: "preCondition",
  SCRIPT_STEP: "scriptStep",
} as const;

export type ConditionUseSite =
  (typeof CONDITION_USE_SITES)[keyof typeof CONDITION_USE_SITES];

/** Where a row of the properties panel's presets section comes from. */
export const PRESET_ROW_SOURCES = {
  BUILT_IN: "builtIn",
  LIBRARY: "library",
  WORKFLOW_ONLY: "workflowOnly",
} as const;

export type PresetRowSource =
  (typeof PRESET_ROW_SOURCES)[keyof typeof PRESET_ROW_SOURCES];

/** Where an option of a "pick a preset" dropdown comes from. */
export const PRESET_PICKER_SOURCES = {
  WORKFLOW: "workflow",
  LIBRARY: "library",
  BUILT_IN: "builtIn",
} as const;

export type PresetPickerSource =
  (typeof PRESET_PICKER_SOURCES)[keyof typeof PRESET_PICKER_SOURCES];

/** Retry paths used by end-condition handling. */
export const RETRY_KINDS = {
  PASS: "pass",
  FAILURE: "failure",
} as const;

export type RetryKind = (typeof RETRY_KINDS)[keyof typeof RETRY_KINDS];

/** Outcomes returned by one phase of the workflow executor. */
export const WORKFLOW_EXECUTION_OUTCOMES = {
  CONTINUE: CONDITION_ACTIONS.CONTINUE,
  RETRY: CONDITION_ACTIONS.RETRY,
  STOP: "stop",
} as const;

/** Typed callback dispositions when an end-condition retry prompt cannot send. */
export const RETRY_PROMPT_SEND_DISPOSITIONS = {
  RETRY_WHOLE_STEP: "retryWholeStep",
} as const;

export type WorkflowExecutionOutcome =
  (typeof WORKFLOW_EXECUTION_OUTCOMES)[keyof typeof WORKFLOW_EXECUTION_OUTCOMES];

// ============================================================================
// COMPARE_SOURCES - compareSource values for script evaluation
// ============================================================================
export const COMPARE_SOURCES = {
  STDOUT: "stdout",
  STDERR: "stderr",
  EXIT_CODE: "exitCode",
} as const;

/** The compare source used when a script condition does not pin one. */
export const DEFAULT_COMPARE_SOURCE = COMPARE_SOURCES.EXIT_CODE;

// ============================================================================
// SCRIPT OPERATORS - how a script condition compares its source against
// `expected`. Word tokens, never symbols: `operator: >=` is a YAML block-scalar
// parse error and `operator: !=` silently parses to "" (it reads as a YAML tag),
// so display symbols are held in SchemaUiMetadata.
// ============================================================================
export const SCRIPT_OPERATORS = {
  EQ: "eq",
  NE: "ne",
  CONTAINS: "contains",
  NOT_CONTAINS: "notContains",
  GTE: "gte",
  GT: "gt",
  LTE: "lte",
  LT: "lt",
  MATCHES: "matches",
  IS_EMPTY: "isEmpty",
  IS_NOT_EMPTY: "isNotEmpty",
} as const;

/** The operator used when a script condition does not pin one. */
export const DEFAULT_SCRIPT_OPERATOR = SCRIPT_OPERATORS.EQ;

/**
 * Operators that compare text, so `ignoreCase` applies to them. Numeric,
 * regex, and emptiness operators ignore it.
 */
export const SCRIPT_STRING_OPERATORS: readonly string[] = [
  SCRIPT_OPERATORS.EQ,
  SCRIPT_OPERATORS.NE,
  SCRIPT_OPERATORS.CONTAINS,
  SCRIPT_OPERATORS.NOT_CONTAINS,
];

/** Operators that compare numbers, so both sides must parse as numeric. */
export const SCRIPT_NUMERIC_OPERATORS: readonly string[] = [
  SCRIPT_OPERATORS.GTE,
  SCRIPT_OPERATORS.GT,
  SCRIPT_OPERATORS.LTE,
  SCRIPT_OPERATORS.LT,
];

/** Operators that take no `expected` value, so the value input is hidden. */
export const SCRIPT_VALUELESS_OPERATORS: readonly string[] = [
  SCRIPT_OPERATORS.IS_EMPTY,
  SCRIPT_OPERATORS.IS_NOT_EMPTY,
];

// ============================================================================
// WORKFLOW VALIDATION WARNINGS - non-blocking findings from
// `PromptFileParser`. A workflow that produces only warnings still parses,
// loads, and runs; stable codes let CLI/JSON consumers identify a finding
// without parsing its prose.
// ============================================================================
export const WORKFLOW_VALIDATION_WARNING_CODES = {
  /** An unrecognized optional key will be ignored by this ctrlyoke version. */
  UNKNOWN_PROPERTY: "unknown-property",
  CONDITION_PRESET_UNRESOLVED: "condition-preset-unresolved",
  /**
   * A condition or script step's `script` is `ctrlyoke:<name>` but ctrlyoke
   * has no built-in check of that name; the condition errors when it runs.
   */
  UNKNOWN_BUILT_IN_CHECK: "unknown-built-in-check",
  /**
   * A `worktree: { use }` names no preset in the catalog its scope resolves
   * against; the run (or that sub-workflow step) would fail before it starts.
   */
  WORKTREE_PRESET_UNRESOLVED: "worktree-preset-unresolved",
  /**
   * A script comparison states a `compareSource`/`operator` but gives no
   * `expected` value, so the stated comparison never runs and the check falls
   * back to "the script exited 0".
   */
  SCRIPT_COMPARISON_INCOMPLETE: "script-comparison-incomplete",
  /** The authored queue already exceeds its workflow-level `maxSteps`. */
  STEP_LIMIT_EXCEEDED: "step-limit-exceeded",
  /**
   * A root file reads its parent's output (`$parent:…` or
   * `priorContext: { parent }`), which only exists when the file runs as a
   * child step.
   */
  PARENT_REFERENCE_IN_ROOT_FILE: "parent-reference-in-root-file",
  /**
   * A step's inline workflow has no steps yet. A working file (draft or run)
   * loads with this diagnostic, because a name-only first edit inside a new
   * inline workflow is a valid draft; an authored file and a launch refuse it.
   */
  EMPTY_INLINE_WORKFLOW: "empty-inline-workflow",
  /**
   * An enabled prompt or script step has no text yet (the Add step menu's
   * "New … step"). Loads with this in a working file; refused everywhere else.
   */
  EMPTY_STEP: "empty-step",
  /**
   * A step is linked to a step preset that cannot be used (an unknown name or
   * a missing required param). It loads as an unfinished placeholder, so it is
   * raised instead of `EMPTY_STEP` for that step, and is refused the same way.
   */
  UNRESOLVED_STEP_PRESET: "unresolved-step-preset",
} as const;

// ============================================================================
// SCRIPT OUTPUT SOURCES - Origin values for unified script execution output
// ============================================================================
export const SCRIPT_OUTPUT_SOURCES = {
  SCRIPT_STEP: "script", // keeps today's value — see migration note
  PRE_CONDITION: "preCondition",
  END_CONDITION: "endCondition",
  WORKTREE_SETUP: "worktreeSetup",
} as const;

/**
 * Human labels for each script output source, used wherever a script's
 * verdict or failure is described in words (the CLI's verdict line, and the
 * status row for an evaluation that never ran).
 */
export const SCRIPT_SOURCE_LABELS: Record<
  (typeof SCRIPT_OUTPUT_SOURCES)[keyof typeof SCRIPT_OUTPUT_SOURCES],
  string
> = {
  script: "Script step",
  preCondition: "Pre-condition",
  endCondition: "End condition",
  worktreeSetup: "Worktree setup",
};

/** Scope values for templates stored in user or workspace state. */
export const TEMPLATE_SCOPES = {
  USER: "user",
  WORKSPACE: "workspace",
} as const;

export type TemplateScope =
  (typeof TEMPLATE_SCOPES)[keyof typeof TEMPLATE_SCOPES];

/** A custom template's catalog id: `custom:<scope>:<file basename>`. */
export function buildCustomTemplateId(
  scope: TemplateScope,
  name: string
): string {
  return `custom:${scope}:${name}`;
}

/** Provenance for a template variable's effective default. */
export const TEMPLATE_VARIABLE_DEFAULT_SOURCES = {
  TEMPLATE: "template",
  USER: "user",
  WORKSPACE: "workspace",
} as const;

export type TemplateVariableDefaultSource =
  (typeof TEMPLATE_VARIABLE_DEFAULT_SOURCES)[keyof typeof TEMPLATE_VARIABLE_DEFAULT_SOURCES];

/** IDs for built-in templates whose content is generated or bundled. */
export const TEMPLATE_IDS = {
  BLANK: "blank",
} as const;

/** Sources reported for user-created and workspace-discovered templates. */
export const TEMPLATE_SOURCES = {
  USER: "user",
} as const;

/** Message discriminants exchanged with the history-index rebuild worker. */
export const HISTORY_SEARCH_REBUILD_MESSAGE_TYPES = {
  PROGRESS: "progress",
  SUCCESS: "success",
  ERROR: "error",
} as const;

export type HistorySearchRebuildMessageType =
  (typeof HISTORY_SEARCH_REBUILD_MESSAGE_TYPES)[keyof typeof HISTORY_SEARCH_REBUILD_MESSAGE_TYPES];

/** Scope values projected for files changed during a run. */
export const RUN_FILE_CHANGE_SCOPES = {
  WORKSPACE: "workspace",
  EXTERNAL: "external",
} as const;

export type RunFileChangeScope =
  (typeof RUN_FILE_CHANGE_SCOPES)[keyof typeof RUN_FILE_CHANGE_SCOPES];

export const OUTPUT_SUBAGENT_SCOPES = {
  ALL: "all",
  MAIN: "main",
  SUBAGENTS: "subagents",
} as const;
export type OutputSubagentScope =
  (typeof OUTPUT_SUBAGENT_SCOPES)[keyof typeof OUTPUT_SUBAGENT_SCOPES];

/**
 * Why an output stub hides its rows: a kind or scope filter, or a hidden
 * subagent (grouped by its outermost hidden ancestor).
 */
export const OUTPUT_FILTERED_RUN_REASONS = {
  FILTER: "filter",
  SUBAGENT: "subagent",
  /** One event the user hid by itself; never merged with its neighbors. */
  EVENT: "event",
} as const;
export type OutputFilteredRunReason =
  (typeof OUTPUT_FILTERED_RUN_REASONS)[keyof typeof OUTPUT_FILTERED_RUN_REASONS];

// ============================================================================
// HISTORY SEARCH TAXONOMY - Independent event and matched-field dimensions
// ============================================================================
export const HISTORY_EVENT_KINDS = {
  PROMPT: "prompt",
  RESPONSE: "response",
  THINKING: "thinking",
  STEER: "steer",
  QUESTION: "question",
  BASH: "bash",
  TERMINAL_OUTPUT: "terminalOutput",
  FILE_READ: "fileRead",
  FILE_WRITE: "fileWrite",
  FILE_EDIT: "fileEdit",
  FILE_DELETE: "fileDelete",
  TOOL: "tool",
  MCP_TOOL: "mcpTool",
  WEB_SEARCH: "webSearch",
  COMPACTION: "compaction",
  CLI_COMMAND: "cliCommand",
  STATUS: "status",
  SCRIPT: "script",
  PRE_CONDITION: "preCondition",
  END_CONDITION: "endCondition",
} as const;

export const HISTORY_MATCH_FIELDS = {
  PATH: "path",
  CONTENT: "content",
  DIFF: "diff",
  COMMAND: "command",
  OUTPUT: "output",
  RESPONSE: "response",
  ERROR: "error",
} as const;

/**
 * Whether `HistorySearchResponse.totalCount` (see `WorkflowTimelineTypes.ts`)
 * is the true match count or a lower bound from an early-terminated scan.
 */
export const HISTORY_SEARCH_COUNT_STATES = {
  EXACT: "exact",
  AT_LEAST: "atLeast",
} as const;

/**
 * How `HistorySearchResponse.indexState` (see `WorkflowTimelineTypes.ts`) was
 * answered: from a fresh index, from an index still being rebuilt, or from the
 * disk-scan fallback after the indexed path failed.
 */
export const HISTORY_SEARCH_INDEX_STATES = {
  READY: "ready",
  BUILDING: "building",
  FALLBACK: "fallback",
} as const;

// ============================================================================
// EXECUTION PHASES - Identity dimension for prompt and condition attempts
// ============================================================================
export const EXECUTION_PHASES = {
  PROMPT: "prompt", // default; omitted in keys for stability
  PRE_CONDITION: "preCondition",
  END_CONDITION: "endCondition",
  WORKTREE_SETUP: "worktreeSetup",
} as const;

// ============================================================================
// PROMPT PROPERTY NAMES - Single source of truth for PromptStep properties
// Used by dashboard.js to access prompt properties consistently
// ============================================================================
export const PROMPT_PROPERTIES = {
  // Core properties
  PROMPT: "prompt",
  ID: "id",
  NAME: "name",
  ENABLED: "enabled",
  COLOR: "color",
  RUNTIME: "_runtime",

  // Workflow-level properties (multi-step format)
  STEPS: "steps",
  PARALLEL_GROUPS: "parallelGroups",
  PARALLEL: "parallel",
  FAIL_FAST: "failFast",
  FINAL_STEP: "finalStep",
  VARS: "vars",
  CONDITIONS: "conditions",
  WORKTREE_PRESETS: "worktreePresets",
  STEP_PRESETS: "stepPresets",
  USAGE_GUARD: "usageGuard",
  WORKTREE: "worktree",
  TRUSTED_EXTERNAL_ROOTS: "trustedExternalRoots",
  MAX_STEPS: "maxSteps",

  // Step type discriminant
  STEP_TYPE: "type",

  // Script step properties
  SCRIPT: "script",
  /** A script step's preset reference (`{ type: script, use, params? }`). */
  USE: "use",
  PARAMS: "params",
  /** A linked step's step preset name (`{ preset, params? }`). */
  PRESET: "preset",
  /** The in-memory marker of a step expanded from a step preset reference. */
  PRESET_LINK: "presetLink",
  /** Internal MCP provenance: env/param keys supplied as literal values. */
  MCP_LITERAL_ENV_KEYS: "mcpLiteralEnvKeys",
  WORKFLOW_REF: "workflow",
  /** Run-file-only snapshot of the file a `workflow` string names. */
  RESOLVED_WORKFLOW: "resolvedWorkflow",
  /** The definition inside a `resolvedWorkflow` snapshot. */
  SNAPSHOT_DEFINITION: "definition",
  ENV: "env",
  TIMEOUT: "timeoutSec",
  COMPARE_SOURCE: "compareSource",
  OPERATOR: "operator",
  EXPECTED: "expected",
  IGNORE_CASE: "ignoreCase",
  SHELL: "shell",
  ON_PASS: "onPass",
  ON_FAIL: "onFail",

  // Harness/Model properties
  HARNESS: "harness",
  MODEL: "model",
  AGENT: "agent",
  SKILLS: "skills",
  SECRETS: "secrets",

  // Session properties
  RESUME_SESSION: "resumeSession",
  SESSION_ID: "sessionId",
  MCP_SERVERS: "mcpServers",
  HOOKS: "hooks",

  // End condition root
  END_CONDITION: "endCondition",
  // Pre-condition root
  PRE_CONDITION: "preCondition",

  // Context injection
  PRIOR_CONTEXT: "priorContext",
  PRIOR_CONTEXT_DETAIL: "priorContextDetail",

  // CLI overrides
  ADDITIONAL_ARGS: "additionalArgs",
  EXECUTION_MODE: "executionMode",
  TOOL_PERMISSIONS: "toolPermissions",
  SANDBOX: "sandbox",
  SANDBOX_MODE: "sandboxMode",
  REASONING_EFFORT: "reasoningEffort",
  ERROR_BEHAVIOR: "errorBehavior",

  // Template metadata (removed when a template is instantiated)
  TEMPLATE_META: "_templateMeta",
} as const;

/** Keys of one entry in a step's `hooks` list. */
export const WORKFLOW_HOOK_PROPERTIES = {
  COMMAND: "command",
} as const;

/**
 * The kinds of ctrlyoke-authored file. `getCtrlYokeFileKind()` is the single
 * predicate; the VS Code selectors, link provider, language-server exclusion
 * and workspace editor all derive from it.
 */
export const CTRLYOKE_FILE_KINDS = {
  WORKFLOW_YAML: "workflowYaml",
  WORKFLOW_JSON: "workflowJson",
  PROMPT_MARKDOWN: "promptMarkdown",
} as const;
export type WorkflowFileKind =
  (typeof CTRLYOKE_FILE_KINDS)[keyof typeof CTRLYOKE_FILE_KINDS];

/** What the cursor is on inside a ctrlyoke file (`getWorkflowLocation().role`). */
export const WORKFLOW_LOCATION_ROLES = {
  KEY: "key",
  VALUE: "value",
  /** Text sent to the AI: `prompt`, `retryPrompt`, `passRetryPrompt`, `.prompt.md` bodies. */
  PROMPT_TEXT: "promptText",
  /** Shell text: step and condition `script`, hook `command`. */
  SCRIPT_TEXT: "scriptText",
  /** A sub-workflow step's `workflow` file path. */
  WORKFLOW_FILE_PATH: "workflowFilePath",
  NONE: "none",
} as const;
export type WorkflowLocationRole =
  (typeof WORKFLOW_LOCATION_ROLES)[keyof typeof WORKFLOW_LOCATION_ROLES];

/** Which schema object owns the key at the cursor. */
export const WORKFLOW_OBJECT_KINDS = {
  WORKFLOW_ROOT: "workflowRoot",
  PROMPT_STEP: "promptStep",
  SCRIPT_STEP: "scriptStep",
  /** A `type: workflow` step. Its inline `workflow` object is an {@link INLINE_WORKFLOW}. */
  SUB_WORKFLOW_STEP: "subWorkflowStep",
  /**
   * A sub-workflow step's inline `workflow` object, at any depth: an authored
   * workflow definition (queue, final step, single-step shorthand) without the
   * file-only keys.
   */
  INLINE_WORKFLOW: "inlineWorkflow",
  PARALLEL_GROUP: "parallelGroup",
  END_CONDITION: "endCondition",
  PRE_CONDITION: "preCondition",
  TOOL_PERMISSIONS: "toolPermissions",
  ERROR_BEHAVIOR: "errorBehavior",
  HOOK: "hook",
  WORKTREE: "worktree",
  VARS: "vars",
  TEMPLATE_META: "templateMeta",
  /** Frontmatter of a `.prompt.md` file; only `schemaVersion` is meaningful. */
  PROMPT_FILE_FRONTMATTER: "promptFileFrontmatter",
  /** Everything after the optional frontmatter of a `.prompt.md` file. */
  PROMPT_FILE_BODY: "promptFileBody",
  UNKNOWN: "unknown",
} as const;
export type WorkflowObjectKind =
  (typeof WORKFLOW_OBJECT_KINDS)[keyof typeof WORKFLOW_OBJECT_KINDS];

/** Script-step fields copied from authored workflow files into normalized steps. */
export const SCRIPT_STEP_COPY_FIELDS = [
  PROMPT_PROPERTIES.USE,
  PROMPT_PROPERTIES.PARAMS,
  PROMPT_PROPERTIES.MCP_LITERAL_ENV_KEYS,
  PROMPT_PROPERTIES.EXECUTION_MODE,
  PROMPT_PROPERTIES.SECRETS,
  PROMPT_PROPERTIES.ENV,
  PROMPT_PROPERTIES.TIMEOUT,
  PROMPT_PROPERTIES.COMPARE_SOURCE,
  PROMPT_PROPERTIES.OPERATOR,
  PROMPT_PROPERTIES.EXPECTED,
  PROMPT_PROPERTIES.IGNORE_CASE,
  PROMPT_PROPERTIES.SHELL,
  PROMPT_PROPERTIES.ERROR_BEHAVIOR,
  PROMPT_PROPERTIES.ON_PASS,
  PROMPT_PROPERTIES.ON_FAIL,
] as const;

/**
 * Whether the file a recorded `resolvedWorkflow` snapshot was read from still
 * matches it: unchanged, changed since, or no longer there.
 */
export const RESOLVED_WORKFLOW_SOURCE_STATES = {
  UNCHANGED: "UNCHANGED",
  CHANGED: "CHANGED",
  MISSING: "MISSING",
  /** The source is outside the checked roots or over the size cap, so it was not read. */
  UNCHECKED: "UNCHECKED",
} as const;

export type ResolvedWorkflowSourceState =
  (typeof RESOLVED_WORKFLOW_SOURCE_STATES)[keyof typeof RESOLVED_WORKFLOW_SOURCE_STATES];

/** Sub-workflow step fields copied from authored workflow files into normalized steps. */
export const SUB_WORKFLOW_STEP_COPY_FIELDS = [
  PROMPT_PROPERTIES.NAME,
  PROMPT_PROPERTIES.ENABLED,
  PROMPT_PROPERTIES.COLOR,
  PROMPT_PROPERTIES.WORKFLOW_REF,
  PROMPT_PROPERTIES.ON_FAIL,
] as const;

/** Retry attempts allowed when an error policy selects retry without a limit. */
export const DEFAULT_ERROR_BEHAVIOR_RETRIES = 1;

/**
 * `errorBehavior.onError` values. `retry` re-runs the whole step from its
 * pre-condition; `retryPhase` re-runs only the phase that errored
 * (pre-condition, prompt/harness, end-condition, or script).
 */
export const ERROR_BEHAVIOR_ACTIONS = {
  STOP_WORKFLOW: CONDITION_ACTIONS.STOP_WORKFLOW,
  RETRY: CONDITION_ACTIONS.RETRY,
  RETRY_PHASE: "retryPhase",
  CONTINUE: CONDITION_ACTIONS.CONTINUE,
} as const;

export type ErrorBehaviorAction =
  (typeof ERROR_BEHAVIOR_ACTIONS)[keyof typeof ERROR_BEHAVIOR_ACTIONS];

/** True for either retry scope (`retry` or `retryPhase`). */
export function isErrorBehaviorRetry(action: ErrorBehaviorAction): boolean {
  return (
    action === ERROR_BEHAVIOR_ACTIONS.RETRY ||
    action === ERROR_BEHAVIOR_ACTIONS.RETRY_PHASE
  );
}

/** Rendering variants supported by the shared script condition editor. */
export const SCRIPT_CONDITION_VARIANTS = {
  END_CONDITION: PROMPT_PROPERTIES.END_CONDITION,
  PRE_CONDITION: PROMPT_PROPERTIES.PRE_CONDITION,
  SCRIPT_STEP: "scriptStep",
} as const;

/**
 * Every workflow-level property the dashboard's properties panel owns.
 *
 * Both directions of the wire read from this list — the extension when it
 * picks properties out of a working file, and the webview when it normalizes an
 * incoming payload — because a key present in one list and missing from the
 * other silently reverts to a global default the moment the user switches
 * workflows and back.
 */
export const WORKFLOW_PROPERTY_KEYS = [
  PROMPT_PROPERTIES.HARNESS,
  PROMPT_PROPERTIES.MODEL,
  PROMPT_PROPERTIES.EXECUTION_MODE,
  PROMPT_PROPERTIES.AGENT,
  PROMPT_PROPERTIES.SKILLS,
  PROMPT_PROPERTIES.SECRETS,
  PROMPT_PROPERTIES.VARS,
  PROMPT_PROPERTIES.RESUME_SESSION,
  PROMPT_PROPERTIES.SESSION_ID,
  PROMPT_PROPERTIES.MCP_SERVERS,
  PROMPT_PROPERTIES.HOOKS,
  PROMPT_PROPERTIES.END_CONDITION,
  PROMPT_PROPERTIES.PRE_CONDITION,
  PROMPT_PROPERTIES.CONDITIONS,
  PROMPT_PROPERTIES.ERROR_BEHAVIOR,
  PROMPT_PROPERTIES.PRIOR_CONTEXT,
  PROMPT_PROPERTIES.PRIOR_CONTEXT_DETAIL,
  PROMPT_PROPERTIES.ADDITIONAL_ARGS,
  PROMPT_PROPERTIES.TOOL_PERMISSIONS,
  PROMPT_PROPERTIES.SANDBOX,
  PROMPT_PROPERTIES.SANDBOX_MODE,
  PROMPT_PROPERTIES.REASONING_EFFORT,
  PROMPT_PROPERTIES.WORKTREE,
  PROMPT_PROPERTIES.WORKTREE_PRESETS,
  PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
  PROMPT_PROPERTIES.MAX_STEPS,
  PROMPT_PROPERTIES.USAGE_GUARD,
] as const;

export type WorkflowPropertyKey = (typeof WORKFLOW_PROPERTY_KEYS)[number];

/** Workflow properties carried without a field-by-field editor in the panel. */
export const WORKFLOW_READ_ONLY_PROPERTY_KEYS = [
  // The workflow's own step presets: shown by the Add step menu and edited from
  // the Step presets panel section. Undo and redo restore them (they are in
  // `WORKFLOW_PAYLOAD_PROPERTY_KEYS`, and the host re-expands the linked steps
  // that had not started); the panel's generic property reset skips them,
  // because reset-all writes them itself.
  PROMPT_PROPERTIES.STEP_PRESETS,
] as const;

export type WorkflowReadOnlyPropertyKey =
  (typeof WORKFLOW_READ_ONLY_PROPERTY_KEYS)[number];

/** Every key of the `workflowProperties` wire payload, editable or not. */
export const WORKFLOW_PAYLOAD_PROPERTY_KEYS = [
  ...WORKFLOW_PROPERTY_KEYS,
  ...WORKFLOW_READ_ONLY_PROPERTY_KEYS,
] as const;

export type WorkflowPayloadPropertyKey =
  (typeof WORKFLOW_PAYLOAD_PROPERTY_KEYS)[number];

// End condition property names
export const END_CONDITION_PROPERTIES = {
  SCRIPT: "script",
  EXPECTED: "expected",
  TIMEOUT: "timeoutSec",
  MAX_RETRIES: "maxRetries",
  RETRY_PROMPT: "retryPrompt",
  PASS_RETRY_PROMPT: "passRetryPrompt",
  RESUME_SESSION_ON_RETRY: "resumeSessionOnRetry",
} as const;

/** Which prompt of a step the text belongs to. */
export const PROMPT_DIAGNOSTIC_FIELDS = {
  PROMPT: PROMPT_PROPERTIES.PROMPT,
  RETRY_PROMPT: END_CONDITION_PROPERTIES.RETRY_PROMPT,
} as const;

export type PromptDiagnosticField =
  (typeof PROMPT_DIAGNOSTIC_FIELDS)[keyof typeof PROMPT_DIAGNOSTIC_FIELDS];

/** Name of VS Code's prompt diagnostics collection and each diagnostic's `source`. */
export const PROMPT_DIAGNOSTICS_SOURCE = "ctrlyoke";

/** Quiet time after an edit before VS Code re-lints a prompt file (matches the dashboard lint delay). */
export const PROMPT_DIAGNOSTIC_DEBOUNCE_MS = 300;

// Retry prompt placeholder names for EndConditionEvaluator.buildRetryPrompt().
export const RETRY_PROMPT_PLACEHOLDERS = {
  STDOUT: "stdout",
  STDERR: "stderr",
  EXPECTED_VALUE: "expected",
  ACTUAL_VALUE: "actual",
  EXIT_CODE: "exitCode",
  COMPARE_SOURCE: "compareSource",
} as const;

// ============================================================================
// CLI EVENT TYPES - CLI output event types for structured output rendering
// ============================================================================
export const CLI_EVENT_TYPES = {
  TEXT: "text",
  THINKING: "thinking",
  TERMINAL_OUTPUT: "terminalOutput",

  // Operation-specific tool events (normalized from harness formats)
  BASH_COMMAND: "bashCommand",
  FILE_READ: "fileRead",
  FILE_WRITE: "fileWrite",
  FILE_EDIT: "fileEdit",
  FILE_DELETE: "fileDelete",
  MCP_TOOL_CALL: "mcpToolCall",
  WEB_SEARCH: "webSearch",

  /** Interactive question(s) the AI asked the user mid-turn (Claude's AskUserQuestion
   *  tool, and equivalents on other harnesses). Carries the question set on the
   *  INITIATED event and the resolved answers/decline on the COMPLETED/FAILED one —
   *  see AskUserQuestionData in CliOutputTypes.ts. */
  ASK_USER_QUESTION: "askUserQuestion",

  // Generic fallback for unrecognized tools
  TOOL_CALL: "toolCall",

  TOOL_RESULT: "toolResult",

  /** Conversation compaction checkpoint — shown when the AI auto-compacts the context window */
  COMPACTION: "compaction",

  /** A message that reached the agent outside ctrlyoke's dispatched prompt: human text
   *  typed directly into a live TUI (mid-step or after completion), or a harness-injected
   *  system message. `UserSteerData.attribution` says which. Display-only — never changes
   *  workflow/queue state. See UserEventClassification. */
  USER_STEER: "userSteer",

  /** Divider marking where post-completion follow-up activity (a harness auto-resume
   *  or a human TUI steer) begins within an already-completed step's output. Inserted
   *  at most once per step/attempt/run — see WorkflowInstance.handleSessionActivityResumed
   *  and workflowStore's streaming-event merge. */
  FOLLOW_UP_RESUMED: "followUpResumed",

  /** A Stop hook arrived but the step was deliberately kept running because the
   *  harness still had background work pending (see CliLogMonitor's background-work
   *  hold). Display-only; emitted once per absorbed Stop so the user can see why the
   *  step hasn't completed and which background tasks it is waiting on. */
  BACKGROUND_WORK_HOLD: "backgroundWorkHold",

  /** A headless step ended while background tasks were still running; the harness
   *  stopped them when its session exited. Display-only. */
  BACKGROUND_WORK_ABANDONED: "backgroundWorkAbandoned",

  /** Invisible marker carrying updated context-window usage discovered during
   *  post-completion follow-up activity. Never rendered — consumed by the merge
   *  logic that refreshes a completed step's stats footer (tokens/contextWindow). */
  CONTEXT_WINDOW_SYNC: "contextWindowSync",
} as const;

/**
 * Who wrote a `USER_STEER` message. Events persisted before this field existed
 * carry none and are treated as `USER`.
 */
export const USER_STEER_ATTRIBUTIONS = {
  /** Text a human typed into the live TUI. */
  USER: "user",
  /** A notice the harness injected into the conversation on its own, such as
   *  Claude's image-resize note after a screenshot is read. */
  SYSTEM: "system",
} as const;
export type UserSteerAttribution =
  (typeof USER_STEER_ATTRIBUTIONS)[keyof typeof USER_STEER_ATTRIBUTIONS];

/**
 * What a `WEB_SEARCH` event did. Absent means a search; Codex's built-in web
 * tool also opens a page or searches within one, recorded on the same event.
 */
export const WEB_SEARCH_ACTIONS = {
  SEARCH: "search",
  OPEN_PAGE: "openPage",
  FIND_IN_PAGE: "findInPage",
} as const;
export type WebSearchAction =
  (typeof WEB_SEARCH_ACTIONS)[keyof typeof WEB_SEARCH_ACTIONS];

/** Text projection used when copying or displaying a step's output. */
export const StepOutputTextMode = {
  ASSISTANT: "assistant",
  TRANSCRIPT: "transcript",
} as const;

export const PRIOR_CONTEXT_LIMITS = {
  // full form
  COMMAND_OUTPUT_TAIL_BYTES: 2048,
  TOOL_RESULT_TAIL_BYTES: 1024,
  TOOL_ARGUMENTS_HEAD_BYTES: 512,
  DIFF_BYTES: 65536,
  // summary form (per step)
  /** Head of a step's authored prompt, or of a script step's command. */
  PROMPT_HEAD_BYTES: 8192,
  /** Tail of a prompt step's text (TEXT events only). */
  OUTPUT_TAIL_BYTES: 16384,
  /** Tail of a script step's stdout and stderr combined. */
  SCRIPT_OUTPUT_TAIL_BYTES: 4096,
  /**
   * Total for every summary step in one prompt's prior context (about 100k
   * tokens). When it is exceeded, the earliest summary steps are omitted whole,
   * and the latest one is always kept. Full-detail steps are not counted.
   */
  SUMMARY_BUDGET_BYTES: 409600,
  /**
   * Tail of each earlier attempt's reply in a retried step's attempt list
   * (prior context and `read_output`); the full text is one
   * `read_output { attempt }` call away.
   */
  EARLIER_ATTEMPT_RESPONSE_TAIL_BYTES: 1024,
} as const;

export const PRIOR_CONTEXT_TRUNCATION = {
  HEAD: "head",
  TAIL: "tail",
  OMITTED_START: "start",
  OMITTED_END: "end",
  /** A whole step left out by the summary budget. */
  OMITTED_ALL: "all",
} as const;

export const PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS = {
  TEXT: "text",
  THINKING: "thinking",
  EDIT: "edit",
  CREATE: "create",
  DELETE: "delete",
  COMMAND: "command",
  READ: "read",
  TOOL: "tool",
  SEARCH: "search",
  QUESTION: "question",
  USER_STEER: "userSteer",
  TERMINAL_OUTPUT: "terminalOutput",
} as const;

export type PriorContextTranscriptEntryKind =
  (typeof PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS)[keyof typeof PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS];

export const CLI_OUTPUT_METADATA_KEYS = {
  TIMESTAMP: "timestamp",
  TOTAL_CONFIDENCE: "totalConfidence",
} as const;

/**
 * What triggered a context compaction event.
 * Used by CompactionData.trigger across all harnesses (Claude, OpenCode, etc.)
 */
export const COMPACTION_TRIGGERS = {
  AUTO: "auto",
  MANUAL: "manual",
} as const;

export type CompactionTrigger =
  (typeof COMPACTION_TRIGGERS)[keyof typeof COMPACTION_TRIGGERS];

export const SUBAGENT_SPAWN_STATES = {
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
} as const;

export type SubagentSpawnState =
  (typeof SUBAGENT_SPAWN_STATES)[keyof typeof SUBAGENT_SPAWN_STATES];

// ============================================================================
// RUNNER IDS - Process runner identifiers written into workflow lock files
// ============================================================================
export const RUNNER_IDS = {
  VSCODE: "vscode",
  CLI: "cli",
  SERVER: "server",
} as const;

const RUNNER_ID_SET: ReadonlySet<string> = new Set(Object.values(RUNNER_IDS));

/** Whether `value` names a runner that may own a workflow lock. */
export function isRunnerId(value: unknown): value is RunnerId {
  return typeof value === "string" && RUNNER_ID_SET.has(value);
}

// ============================================================================
// WORKFLOW LOCK STATES - Runner-lock liveness and locality classifications
// ============================================================================
export const WORKFLOW_LOCK_LIVENESS = {
  ABSENT: "absent",
  STALE: "stale",
  ACTIVE: "active",
} as const;

export type WorkflowLockLiveness =
  (typeof WORKFLOW_LOCK_LIVENESS)[keyof typeof WORKFLOW_LOCK_LIVENESS];

/** `ctrlyoke status` verdict on whether an executing run still has a runner. */
export const CLI_STATUS_LIVENESS_STATES = {
  ALIVE: "alive",
  STALE: "stale",
} as const;

export type CliStatusLivenessState =
  (typeof CLI_STATUS_LIVENESS_STATES)[keyof typeof CLI_STATUS_LIVENESS_STATES];

/** Why `ctrlyoke status` reached its liveness verdict for one run. */
export const CLI_STATUS_LIVENESS_REASONS = {
  /** runner.json holds a live lock for this run. */
  ACTIVE: "active",
  /** No usable runner.json exists for the workflow. */
  ABSENT: "absent",
  /** runner.json names a process that is no longer running. */
  STALE_DEAD_PID: "stale-dead-pid",
  /** runner.json's process is alive but its heartbeat stopped. */
  STALE_HEARTBEAT: "stale-heartbeat",
  /** runner.json holds a live lock for a different run of the workflow. */
  OTHER_RUN: "other-run",
} as const;

export type CliStatusLivenessReason =
  (typeof CLI_STATUS_LIVENESS_REASONS)[keyof typeof CLI_STATUS_LIVENESS_REASONS];

export const WORKFLOW_LOCK_LOCALITIES = {
  SELF: "self",
  EXTERNAL: "external",
  INDETERMINATE: "indeterminate",
} as const;

export type WorkflowLockLocality =
  (typeof WORKFLOW_LOCK_LOCALITIES)[keyof typeof WORKFLOW_LOCK_LOCALITIES];

// ============================================================================
// EXTERNAL EXECUTION - Resolver discriminants and rejection reasons
// ============================================================================
export const EXTERNAL_EXECUTION_RESOLUTION_KINDS = {
  NOT_EXTERNAL: "not-external",
  EXTERNAL_ACTIVE_RUN: "external-active-run",
} as const;

export type ExternalExecutionResolutionKind =
  (typeof EXTERNAL_EXECUTION_RESOLUTION_KINDS)[keyof typeof EXTERNAL_EXECUTION_RESOLUTION_KINDS];

export const EXTERNAL_EXECUTION_REASONS = {
  TERMINAL_RUN: "terminal-run",
  NO_ACTIVE_LOCK: "no-active-lock",
  SELF_OWNED: "self-owned",
  INDETERMINATE_OWNER: "indeterminate-owner",
  RUN_REF_MISMATCH: "run-ref-mismatch",
  UNREADABLE_WORKING_FILE: "unreadable-working-file",
} as const;

export type ExternalExecutionReason =
  (typeof EXTERNAL_EXECUTION_REASONS)[keyof typeof EXTERNAL_EXECUTION_REASONS];

export const EXTERNAL_EXECUTION_DECISION_STATES = {
  NOT_INSPECTED: "not-inspected",
} as const;

export const EXTERNAL_EXECUTION_WATCH_ACTIONS = {
  ELIGIBLE: "eligible",
  REJECTED: "rejected",
} as const;

export type ExternalExecutionWatchAction =
  (typeof EXTERNAL_EXECUTION_WATCH_ACTIONS)[keyof typeof EXTERNAL_EXECUTION_WATCH_ACTIONS];

// ============================================================================
// PERMISSION MODES - Tool permission mode values
// ============================================================================
export const PERMISSION_MODES = {
  DANGEROUSLY_ALLOW_ALL: "dangerouslyAllowAll",
  ALLOW_ALL: "allowAll",
  AUTO: "auto",
  CUSTOM: "custom",
  NONE: "none",
} as const;

export type PermissionMode =
  (typeof PERMISSION_MODES)[keyof typeof PERMISSION_MODES];

export function isPermissionMode(value: unknown): value is PermissionMode {
  return Object.values(PERMISSION_MODES).includes(value as PermissionMode);
}

/**
 * Whether a permission mode passes the given tool list to the harness.
 * `allowAll` already grants every tool, so only `custom` applies the allow
 * list as a limit. In `auto`, the allow list pre-approves tools but does not
 * limit what runs. The deny list applies in `allowAll`, `custom` and `auto`. Diagnostics
 * about a list the mode ignores would describe a rule that never runs.
 */
export function permissionModeAppliesToolList(
  mode: PermissionMode,
  list:
    | typeof PERMISSION_CAPABILITY_KEYS.ALLOWED_TOOLS
    | typeof PERMISSION_CAPABILITY_KEYS.DENIED_TOOLS
): boolean {
  return list === PERMISSION_CAPABILITY_KEYS.ALLOWED_TOOLS
    ? mode === PERMISSION_MODES.CUSTOM || mode === PERMISSION_MODES.AUTO
    : mode === PERMISSION_MODES.ALLOW_ALL ||
        mode === PERMISSION_MODES.CUSTOM ||
        mode === PERMISSION_MODES.AUTO;
}

// ============================================================================
// TOOL PERMISSION CATEGORIES - Shared tool categories used by permission rules
// ============================================================================
export const TOOL_PERMISSION_CATEGORIES = {
  BASH: "bash",
  SHELL: "shell",
  READ: "read",
  WRITE: "write",
  EDIT: "edit",
  MCP: "mcp",
  GIT: "git",
} as const;

export const PERSISTENT_VALUE_INSTALL_RESULT_KINDS = {
  NO_OP: "no-op",
  WRITTEN: "written",
  DECLINED: "declined",
} as const;

export type ToolPermissionCategory =
  (typeof TOOL_PERMISSION_CATEGORIES)[keyof typeof TOOL_PERMISSION_CATEGORIES];

/** Tool names used by the output pane's compact tool-badge previews. */
export const OUTPUT_TOOL_BADGE_LABELS = {
  BASH: "bash",
  SHELL: "shell",
  READ: "read",
  WRITE: "write",
  EDIT: "edit",
} as const;

export type OutputToolBadgeLabel =
  (typeof OUTPUT_TOOL_BADGE_LABELS)[keyof typeof OUTPUT_TOOL_BADGE_LABELS];

// ============================================================================
// LOG LEVELS - Webview → Extension log level strings (LOG_MESSAGE payload)
// ============================================================================
export const LOG_LEVELS = {
  TRACE: "trace",
  DEBUG: "debug",
  INFO: "info",
  WARN: "warn",
  ERROR: "error",
} as const;

// ============================================================================
// ATTACHMENT PREFIXES - id namespace for <attachment> XML elements
// ============================================================================
export const ATTACHMENT_PREFIXES = {
  FILE: "file",
  SYMBOL: "symbol",
  DIRECTORY: "directory",
  SELECTION: "selection",
  GIT: "git", // git:diff, git:staged, git:stash:N, git:commit:<hash>
} as const;

// ============================================================================
// OUTPUT HISTORY KINDS - kind field values for OrderedHistoryEntry discriminated union
// ============================================================================
export const OUTPUT_HISTORY_KINDS = {
  CLI: "cli",
  STATUS: "status",
  RUNTIME: "runtime",
  SUB_WORKFLOW: "subWorkflow",
} as const;

export const SUB_WORKFLOW_DASHBOARD_LABELS = {
  workflow: "Workflow",
  /** Shown when a child attempt's history cannot be read for its changes dialog. */
  childChangesUnavailable:
    "Couldn't load this sub-workflow's changes. Its run may have been deleted.",
  /** Shown when a child attempt's history holds no file changes to list. */
  childChangesEmpty: "This sub-workflow has no recorded file changes to show.",
  /** The "Runs of this step" button; a count follows once the step's attempts are known. */
  runsButton: "Runs",
  runsButtonTitle: "Show this step's child runs",
  runsThisRun: "This run",
  runsOtherRuns: "Other runs",
  runsLoading: "Loading runs…",
  runsEmpty: "This step has no child runs.",
  runsEmptyThisRun: "No attempts in this run yet.",
  runsCurrent: "current",
  runsAttemptPrefix: "Attempt",
  runsRunPrefix: "Run",
  runsDelete: "Delete",
  runsDeleteTitle: "Permanently delete this child run",
  runsDeleteDialogTitle: "Delete child run?",
  runsDeleteBody:
    "This permanently deletes this child run's directory, its output and its history. This cannot be undone. The step's definition is not changed.",
  runsDeleteConfirm: "Delete permanently",
  runsDeleteCancel: "Cancel",
  /** The step row's drill-in chevron (and its context-menu twin): see `SUB_WORKFLOW_OPEN_TARGET_KINDS`. */
  openRun: "Open child run",
  openRunTitle: "Open this step's child run",
  openDefinition: "Open workflow",
  openDefinitionTitle: "Open this step's workflow",
  /** The same targets as step context-menu entries (title case, like their neighbours). */
  openRunMenu: "Open Child Run",
  openDefinitionMenu: "Open Workflow",
  /** Context-menu entry that deletes the child run the chevron opens. */
  deleteChildRun: "Delete Child Run…",
  deleteChildRunActiveTitle: "Cannot delete a child run while it is running",
  warning: "Completed with a warning",
  outcome: "Outcome",
  failure: "Failure",
  branch: "Branch",
  merge: "Merge",
  conflictFiles: "Conflicts",
  worktree: "Worktree",
  worktreeTitle: "Runs in its own worktree",
  mergeConflict: "Merge conflict",
  mergeConflictReason:
    "The lane's branch conflicts with the parent's checkout. Its branch is kept for a later step to merge.",
  mergeBlocked: "Merge blocked",
  mergeBlockedReason:
    "The parent's checkout was busy, so the lane did not merge. Its branch is kept for a later step to merge.",
  mergeAbortFailed: "Merge abort failed",
  mergeAbortFailedReason:
    "The lane's conflicting merge could not be aborted. Check the parent's checkout.",
  /** Execution preview: a file child's entry reads "Runs <file>". */
  previewRuns: "Runs",
  previewFileNote:
    "The child workflow uses its own harness, model and settings when it starts. Its steps are not previewed.",
  previewChildRun: "Child run",
  previewInlineNote:
    "Runs as a child run with this workflow's settings and variables. Its earlier-step references address the child run.",
  previewDisabledChildNote:
    "The child's step is disabled, so the child starts, skips it and runs nothing.",
  /** A workflow step's header and summary in the parent's output pane. */
  openChildTitle: "Open this child run",
  /** Heads a running child's live output window under its summary. */
  liveOutput: "Live output",
  /** Heads a child's last output, once it stopped, under its summary. */
  latestOutput: "Latest output",
  /** Above a child's script output the parent shows only the end of. */
  outputCut: "Earlier output is cut here. Open the child run to see all of it.",
  childRowSearchLabel: "Sub-workflow run",
  earlierAttemptsOmitted:
    "Earlier attempts are omitted. Open Runs to see them.",
} as const;

/**
 * Where a workflow step's one-click drill-in goes: the child run it launched
 * in the run on screen, or (before it has started) its definition.
 */
export const SUB_WORKFLOW_OPEN_TARGET_KINDS = {
  RUN: "run",
  DEFINITION: "definition",
} as const;
export type SubWorkflowOpenTargetKind =
  (typeof SUB_WORKFLOW_OPEN_TARGET_KINDS)[keyof typeof SUB_WORKFLOW_OPEN_TARGET_KINDS];

export function formatStepChildRunsButton(count?: number): string {
  return count
    ? `${SUB_WORKFLOW_DASHBOARD_LABELS.runsButton} (${count})`
    : SUB_WORKFLOW_DASHBOARD_LABELS.runsButton;
}

export function joinStepChildRunLabel(parts: readonly string[]): string {
  return parts.join(" · ");
}

/** "3 / 5 steps" for a child row: steps run over the child's step count. */
export function formatChildRunStepsLabel(
  stepsRun: number,
  stepCount: number
): string {
  return `${stepsRun} / ${stepCount} ${stepCount === 1 ? "step" : "steps"}`;
}

/** Follow-up queue steps added since the parent last settled this attempt. */
export function formatChildRunFollowUpsLabel(count: number): string {
  return `+${count} follow-up${count === 1 ? "" : "s"}`;
}

/** "2 nested" for a child row whose attempt launched descendants. */
export function formatChildRunNestedLabel(descendantCount: number): string {
  return `${descendantCount} nested`;
}

/** "Attempt 2" for a child row of a step that ran more than once. */
export function formatChildRunAttemptLabel(attempt: number): string {
  return `Attempt ${attempt}`;
}

/** The execution preview's "Runs <file>" entry for a file-referenced child. */
export function formatSubWorkflowRunsLabel(workflowPath: string): string {
  return `${SUB_WORKFLOW_DASHBOARD_LABELS.previewRuns} ${workflowPath}`;
}

function stepEditorModeLabel(label: string, description: string) {
  return { label, description, title: `${label} step: ${description}` };
}

/**
 * The step editor's step types: each kind's label, its one-line description
 * (a row of the header's step-type picker) and the tooltip built from both.
 */
export const STEP_EDITOR_MODE_LABELS = {
  [STEP_TYPES.PROMPT]: stepEditorModeLabel(
    "Prompt",
    "Sends text to an AI harness"
  ),
  [STEP_TYPES.SCRIPT]: stepEditorModeLabel(
    "Script",
    "Runs a shell command with no AI interaction"
  ),
  [STEP_TYPES.WORKFLOW]: stepEditorModeLabel(
    "Workflow",
    "Runs another workflow, from a file or defined inline, as a child run"
  ),
} as const satisfies Record<
  (typeof STEP_TYPES)[keyof typeof STEP_TYPES],
  { label: string; description: string; title: string }
>;

/**
 * The step editor's Workflow mode (`type: workflow`): its File form
 * (`workflow: <path>`) and its Inline form (an inline single-step definition,
 * D13, edited in the prompt or script editor of the step it wraps).
 */
export const SUB_WORKFLOW_EDITOR_LABELS = {
  newStep: "New Workflow Step",
  editing: "Editing: Workflow Step",
  editingFinal: "Editing: Final Workflow Step",
  file: "Workflow file",
  fileTitle:
    "The workflow file this step runs as a child run. A relative path resolves from the workspace, like a prompt file reference.",
  filePlaceholder: "path/to/workflow.ctrlyoke.yaml",
  browse: "Browse…",
  browseTitle: "Pick a workflow file",
  pickerTitle: "Select Workflow File",
  pickerAction: "Use File",
  onFail: "On Fail",
  onFailTitle:
    "What to do when the child run fails or cannot start. A stopped child always stops the parent.",
  fileRequired: "Workflow file is required",
  form: "Workflow",
  formFile: "File",
  formFileTitle: "Run a workflow file as the child run",
  formInline: "Inline",
  formInlineTitle:
    "Define the child run inside this workflow. It inherits this workflow's settings and vars, as an ordinary step would.",
  inlineRequired: "Create the inline workflow first",
} as const;

/** The one refusal wording for preparing a new run while its lineage executes (host and menu tooltip). */
export const PREPARE_NEW_RUN_EXECUTING_ERROR =
  "Cannot prepare a new run while this workflow is executing";

/**
 * Wording shared by file-copy frames, wrapper rows and editor cards (phase 5).
 * `RUNS` takes the step count already formatted ("3 steps"), so pluralization
 * stays with the dashboard's own helper.
 */
export const FILE_WORKFLOW_TEXT = {
  TITLE: "This run's file copy",
  /** `readAt` is the already-formatted read time; omit it when the run did not record one. */
  COPY: (file: string, readAt?: string) =>
    `Changes here apply to this run's copy of ${file}${readAt ? `, read ${readAt}` : ""}. Changes stay in this run; the file is not changed. Re-run reads the file again.`,
  CHANGED:
    "The file has changed since; this run keeps its copy, and the next run of the workflow reads the file again.",
  MISSING:
    "The file is no longer there; this run keeps its copy, and the next run of the workflow needs the file restored to read it again.",
  CHANGED_MARKER: "File changed",
  MISSING_MARKER: "File missing",
  PARENT_CONTINUED: (file: string) =>
    `The parent has continued past this step; this follow-up changes this run's copy of ${file} only, not what the parent already used.`,
  TRUSTED_ROOTS:
    "Trusted external roots are set by the workflow file and cannot be changed in this run's copy.",
  EDIT: "Open this run's copy",
  RUNS: (file: string, steps: string) => `Runs ${file} · ${steps}`,
} as const;

/**
 * The step editor's inline-workflow controls (design §6): the empty form's
 * New button and the defined form's summary card.
 */
export const INLINE_WORKFLOW_CARD_TEXT = {
  EXTRACT: "Extract to file…",
  EXTRACT_TITLE: "Extract inline workflow to a file",
  EXTRACT_PATH: "New workspace-relative workflow file path",
  EXTRACT_PREVIEW: "Preview",
  EXTRACT_CONFIRM: "Extract",
  EXTRACT_KEYS: "Inherited keys added:",
  EXTRACT_VARS: "Inherited variable names added:",
  EXTRACT_REFERENCES: "Unresolvable references:",
  EXTRACT_TRUST: "External-root trust scope:",
  /** Display text for each `INLINE_EXTRACT_TRUST_SCOPES` value. */
  EXTRACT_TRUST_SCOPE_LABELS: {
    inherit: "inherited from the folders agents get by default",
    none: "no external roots",
    restricted: "only these roots:",
  } satisfies Record<InlineExtractTrustScope, string>,
  EXTRACT_PENDING_ROOTS: "External roots requiring approval:",
  EXTRACT_SECRETS: "Secret grants requiring approval:",
  EXTRACT_APPROVALS: "Approvals do not transfer to the new file.",
  EXTRACT_DEFAULTS:
    "The parent did not record settings defaults; omitted keys were inferred from current settings.",
  EXTRACT_SAVE_FIRST: "Save this step before extracting it.",
  EXTRACT_MOVED: "The workflow or step changed. Close and open Extract again.",
  EXTRACT_DROPPED_KEYS: "Settings defaults omitted:",
  EXTRACT_DROPPED_VARS: "Unattributed variables omitted:",
  EXTRACT_CLI_VARS: "Variables supplied by --var omitted:",
  EXTRACT_SECRETS_UNCHECKED: "Secret grants could not be checked.",
  EXTRACT_KEPT: "The created file was kept:",
  NEW: "New inline workflow",
  NEW_HINT:
    "Open an empty inline workflow. Nothing is added to this workflow until you change it.",
  EDIT: "Edit inline workflow",
  EDIT_SAVE_FIRST: "Save this step before editing its inline workflow.",
  /** Why the controls that need a wrapper step in a workflow are off for a preset. */
  PRESET_UNAVAILABLE:
    "Not available while editing a preset: add the preset to a workflow, then edit the step there.",
  EDIT_MANAGED: "This workflow is externally managed and cannot be edited.",
  EDIT_ARROW: "→",
  /** Opens the child run a started step launched (replaces Edit). */
  VIEW_RUN: "View run",
  VIEW_RUN_TITLE: "Open the run this step started",
  TITLE: "Inline workflow",
  STEPS_LABEL: "Steps",
  HARNESS_LABEL: "Harness",
  WORKTREE_LABEL: "Worktree",
  FINAL_STEP_LABEL: "Final step",
  FINAL_STEP_YES: "Yes",
  FINAL_STEP_NO: "None",
  HARNESS_INHERITED: "Inherited",
  /** Shown beside a started wrapper whose child run exists. */
  /** Shown for a started wrapper that ended before a child run was created. */
  NO_CHILD_RUN: "This step ended before its child run started.",
  STARTED_TITLE: "This step has started and can no longer be edited.",
  /** Shown beside a started wrapper that is still running before its child run has started. */
  CHILD_RUN_PENDING:
    "This step is running. Its child run link appears once the child run starts.",
  /** The Copy from existing… dropdown's closed label. */
  COPY_FROM_EXISTING: "Copy from existing…",
  COPY_FROM_EXISTING_TITLE:
    "Copy another workflow into this step as an inline workflow. Nothing changes until you confirm.",
  COPY_FROM_EXISTING_NONE: "No other workflows to copy",
  /** The File form's button. */
  INLINE_A_COPY: "Inline a copy",
  INLINE_A_COPY_TITLE:
    "Copy this step's workflow file into the step as an inline workflow. Nothing changes until you confirm.",
  INLINE_A_COPY_EMPTY_PATH: "Enter a workflow file first.",
  /** Copy needs an open workflow address to resolve references against. */
  COPY_NO_ADDRESS: "Open a workflow first.",
  REFRESH_FROM: "Refresh from",
  REFRESH_REPLACES:
    "This replaces the inline workflow, including any edits made since it was copied.",
  COPY_CONFIRM_TITLE: "Copy workflow into this step",
  COPY_REFUSED_TITLE: "Could not copy the workflow",
  COPY_CONFIRM: "Copy into step",
  COPY_CANCEL: "Cancel",
  COPY_CLOSE: "Close",
  COPY_SOURCE_FILE:
    "Copied from the workflow file below. Edits made in the dashboard to that workflow's runs are not included.",
  COPY_SOURCE_HEAD_RUN:
    "Copied from the workflow's latest run, as the dashboard last saved it.",
  COPY_SOURCE_HEAD_DRAFT:
    "Copied from the workflow's draft, as the dashboard last saved it.",
  COPY_DROPPED_FILE_KEYS:
    "Left out because an inline workflow cannot hold them:",
  COPY_DROPPED_TRUST_ROOTS:
    "Trusted external roots left out. The copy's references to files outside the workspace now need this workflow's trust:",
  COPY_DROPPED_TRUST_ROOTS_NONE:
    "The source trusted no external roots. The copy's references to files outside the workspace now need this workflow's trust.",
  COPY_DROPPED_DEFAULTED_KEYS:
    "Settings defaults left out, so the copy follows this workflow's settings:",
  COPY_EXCLUDED_CLI_VARS:
    "Variables supplied by --var left out, so the copy holds only the author's values:",
  COPY_DEFAULTED_KEYS_INFERRED:
    "These were guessed: the source did not record which values came from settings, so keys equal to today's settings were left out.",
  COPY_UNRESOLVABLE_BLOCKING:
    "These references have no valid spelling inside this workflow, so the copy cannot be made:",
  COPY_UNRESOLVABLE_WARNING:
    "These paths did not resolve in the source either, and are copied as written:",
  COPY_UNRESOLVABLE_REASONS: {
    noSourceBase: "needs a saved workflow file to resolve from",
    outsideWorkspace: "is outside the workspace",
    notFound: "was not found",
  } satisfies Record<UnresolvableReferenceReason, string>,
} as const;

/** Worktree summary text by where an inline definition's `worktree` places it. */
export const INLINE_WORKFLOW_CARD_WORKTREE_LABELS = {
  [SUB_WORKFLOW_WORKTREE_PLACEMENTS.INHERITED]: "Parent's checkout",
  [SUB_WORKFLOW_WORKTREE_PLACEMENTS.MAIN_CHECKOUT]: "Main checkout",
  [SUB_WORKFLOW_WORKTREE_PLACEMENTS.MANAGED]: "Managed worktree",
  [SUB_WORKFLOW_WORKTREE_PLACEMENTS.NAMED]: "Named worktree",
} as const satisfies Record<SubWorkflowWorktreePlacement, string>;

/**
 * The step editor's Workflow-mode forms: a workflow file reference or an
 * inline single-step definition (D13). Never stored; the form is read from
 * the step's `workflow` shape.
 */
export const SUB_WORKFLOW_EDITOR_FORMS = {
  FILE: "file",
  INLINE: "inline",
} as const;

export type SubWorkflowEditorForm =
  (typeof SUB_WORKFLOW_EDITOR_FORMS)[keyof typeof SUB_WORKFLOW_EDITOR_FORMS];

/**
 * Dashboard entry points that copy a workflow file's steps onto the displayed
 * workflow (`APPEND_FILE` with `appendMode: steps`): the New split button and
 * the workspace viewer's file menu. Only the steps are copied; the file's
 * workflow-level fields are not, and a run is not continued.
 */
export const APPEND_STEPS_FROM_FILE_LABELS = {
  menuItem: "Append Steps from File...",
  fileMenuItem: "Append Steps to Workflow",
  title:
    "Copy a workflow file's steps onto the end of this workflow. Its workflow-level settings are not copied, and nothing starts",
  pickerTitle: "Append Steps from Workflow File",
  pickerAction: "Append Steps",
} as const;

/**
 * Dashboard entry points that add a workflow as one sub-workflow step: the
 * workflow dropdown's row menu, the New split button's workflow picker and
 * the workspace viewer's file menus.
 */
export const SUB_WORKFLOW_QUEUE_LABELS = {
  loading: "Loading workflows…",
  /** The workflow dropdown's item on any workflow other than the open one. */
  appendToOpen: "Append to Open Workflow",
  appendToOpenTitle:
    "Add this workflow as one sub-workflow step at the end of the open workflow. Nothing starts",
  appendToOpenNoQueue: "Open a workflow to append to first",
  runAlongside: "Run Workflow Alongside Current Step…",
  runAlongsideTitle:
    "Choose a workflow, or browse for a file, to run as a child run beside the step running now",
  /** The New menu's item, on a draft or a run alike: nothing starts. */
  appendAsSubWorkflow: "Append as Sub-workflow…",
  appendAsSubWorkflowTitle:
    "Add one step that runs a workflow as a child run, instead of copying its steps. Nothing starts",
  /** The workspace viewer's file-menu item, on a draft or a run alike. */
  appendFileAsSubWorkflow: "Append as Sub-workflow",
  appendFileAsSubWorkflowTitle:
    "Add one step that runs this file as a child run, instead of copying its steps. Nothing starts",
  chooserTitle: "Choose a Workflow",
  browseFile: "Browse for a file…",
  pickerTitle: "Append Workflow File as Sub-workflow",
  pickerAlongsideTitle: "Run Workflow File Alongside Current Step",
  pickerAction: "Append Sub-workflow",
  pickerAlongsideAction: "Run Alongside",
  externalRun:
    "This run is executing in another process; only Run Alongside can reach it",
} as const;

/**
 * Why a step cannot be started beside the running one. Shared by the prompt
 * editor's Run menu and "Run Workflow Alongside Current Step…", which the
 * backend refuses for the same reasons.
 */
export const PARALLEL_DISPATCH_REFUSALS = {
  pausing: "Workflow is pausing",
  noStepRunning: "No step is running",
  finalStep: "The final step can't run in parallel",
  widthOne: "Parallel width is 1 — raise `queue.maxParallelSteps`",
} as const;

export const OUTPUT_ACTIVITY_KINDS = {
  TEXT: "text",
  STRUCTURED: "structured",
  STATUS: "status",
  SCRIPT: "script",
} as const;

/** Message types produced by the live/history output projection. */
export const OUTPUT_MESSAGE_TYPES = {
  STATUS: "status",
  CLI: "cli",
} as const;

export type OutputMessageType =
  (typeof OUTPUT_MESSAGE_TYPES)[keyof typeof OUTPUT_MESSAGE_TYPES];

// ============================================================================
// RUN OUTPUT RESOLVER EVENT KINDS - Events emitted while reducing a run timeline
// ============================================================================
export const RUN_OUTPUT_RESOLVER_EVENT_KINDS = {
  SUB_WORKFLOW_SETTLED: "subWorkflowSettled",
  ATTEMPT_SETTLED: "attemptSettled",
  ATTEMPT_STARTED: "attemptStarted",
  STREAMING_CHUNK: "streamingChunk",
  STREAMING_EVENTS: "streamingEvents",
  OUTPUT: "output",
  SCRIPT_EXECUTION: "scriptExecution",
  RETRY_SCHEDULED: "retryScheduled",
  FOLLOW_UP_RESPONSE_APPENDED: "followUpResponseAppended",
  ATTEMPT_TERMINATED: "attemptTerminated",
  RUNTIME_TRANSITION: "runtimeTransition",
  RUN_TERMINATED: "runTerminated",
} as const;

export type RunOutputResolverEventKind =
  (typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS)[keyof typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS];

// ============================================================================
// OUTPUT TABS - Output section tab values stored per workflow
// ============================================================================
export const OUTPUT_TABS = {
  OUTPUT: "output",
  TERMINAL: "terminal",
} as const;

export type OutputTab = (typeof OUTPUT_TABS)[keyof typeof OUTPUT_TABS];

// ============================================================================
// SELECT-ALL SCOPES - Dashboard regions that bound Ctrl/Cmd+A
// ============================================================================
/** Attribute marking a region that Ctrl/Cmd+A is confined to. */
export const SELECT_ALL_SCOPE_ATTRIBUTE = "data-select-all-scope";

export const SELECT_ALL_SCOPES = {
  /** Select-all selects the text inside the marked element. */
  CONTENTS: "contents",
  /** The region implements select-all itself; suppress the text selection. */
  HANDLED: "handled",
} as const;

export type SelectAllScope =
  (typeof SELECT_ALL_SCOPES)[keyof typeof SELECT_ALL_SCOPES];

// ============================================================================
// TEXT SELECTION LOCK - Confines a text selection to the element it started in
// ============================================================================
/** Set on <html> while only the marked scope's text is selectable. */
export const TEXT_SELECTION_LOCK_ATTRIBUTE = "data-text-selection-lock";
/** Marks the element that stays selectable during the lock. */
export const TEXT_SELECTION_SCOPE_ATTRIBUTE = "data-text-selection-scope";

// ============================================================================
// OUTPUT SCROLL TARGETS - Persisted output-pane anchor discriminants
// ============================================================================
export const OUTPUT_SCROLL_TARGET_KINDS = {
  ROW: "row",
  BOTTOM: "bottom",
} as const;

export type OutputScrollTargetKind =
  (typeof OUTPUT_SCROLL_TARGET_KINDS)[keyof typeof OUTPUT_SCROLL_TARGET_KINDS];

/** Alignment modes used when navigating output rows. */
export const OUTPUT_SCROLL_ALIGNMENTS = {
  START: "start",
  CENTER: "center",
  END: "end",
} as const;

export type OutputScrollAlignment =
  (typeof OUTPUT_SCROLL_ALIGNMENTS)[keyof typeof OUTPUT_SCROLL_ALIGNMENTS];

/** DOM anchor modes used when capturing a viewport row reference. */
export const OUTPUT_SCROLL_ANCHOR_MODES = {
  CENTER_POINT: "center-point",
  VISIBLE_TOP: "visible-top",
} as const;

export type OutputScrollAnchorMode =
  (typeof OUTPUT_SCROLL_ANCHOR_MODES)[keyof typeof OUTPUT_SCROLL_ANCHOR_MODES];

/**
 * `applyScrollTarget` phases that follow live output. Only these may animate
 * the autoscroll glide; every other phase (restores, width changes, deferred
 * retries after user input) lands instantly.
 *
 * The measurement-flush phases run from `requestAnimationFrame` after
 * deferred row measurements land. While pinned to the bottom they are output
 * growth like any other, and a write there that did not glide would cancel a
 * running glide and paint the whole jump in one frame.
 */
export const OUTPUT_SCROLL_APPLY_PHASES = {
  AUTO_SCROLL: "auto-scroll",
  LAYOUT_EFFECT: "layout-effect",
  MEASUREMENT_FLUSH_FIRST_FRAME: "measurement-flush-raf-1",
  MEASUREMENT_FLUSH_SECOND_FRAME: "measurement-flush-raf-2",
} as const;

export type OutputScrollApplyPhase =
  (typeof OUTPUT_SCROLL_APPLY_PHASES)[keyof typeof OUTPUT_SCROLL_APPLY_PHASES];

/** Default labels used by structured output renderers. */
export const OUTPUT_DEFAULT_LABELS = {
  THINKING: "Thinking",
  REASONING: "Reasoning",
} as const;

/**
 * Fixed labels on the parallel-group output header. Shared because the row's
 * height estimator sizes the very strings the header paints — a divergence
 * there mis-predicts the chip row's wrapping on every group. The group's
 * undo/redo buttons are not here: they carry the same computed
 * `Undo N changes` label as every other undo surface.
 */
export const PARALLEL_GROUP_HEADER_LABELS = {
  ALL_CHIP: "All",
  FILTERS: "Output filters",
} as const;

// ============================================================================
// OUTPUT ROW KINDS - Discriminants for rendered output rows
// ============================================================================
export const OUTPUT_ROW_KINDS = {
  PARALLEL_GROUP_HEADER: "parallel-group-header",
  /** A workflow step's header for one child attempt, like a CLI step's header. */
  SUB_WORKFLOW_HEADER: "sub-workflow-header",
  /** One child attempt of a workflow step, summarized under its header. */
  SUB_WORKFLOW_CHILD: "sub-workflow-child",
  /** Heads a child attempt's output rows under its summary. */
  SUB_WORKFLOW_LATEST_LABEL: "sub-workflow-latest-label",
  /** A running child's latest events, in a fixed-height window. */
  SUB_WORKFLOW_LIVE_WINDOW: "sub-workflow-live-window",
  STEP_ANCHOR: "step-anchor",
  STEP_HIDDEN: "step-hidden",
  /** One line standing in for a run of rows the output filters hide. */
  FILTERED_RUN: "filtered-run",
  FINAL_STEP_LABEL: "final-step-label",
  STATUS: "status",
  CLI_HEADER: "cli-header",
  PROMPT: "prompt",
  CLI_COMMAND: "cli-command",
  SCRIPT_COMMAND: "script-command",
  ERROR: "error",
  STRUCTURED_EVENT: "structured-event",
  PLAIN_RESPONSE: "plain-response",
  SCRIPT_OUTPUT: "script-output",
  SCRIPT_VERDICT: "script-verdict",
  STATS: "stats",
  HEADLESS_APPROVAL: "headless-approval",
} as const;

export type OutputRowKind =
  (typeof OUTPUT_ROW_KINDS)[keyof typeof OUTPUT_ROW_KINDS];

// ============================================================================
// TOOL RESULT STATUSES - Display status for generic tool-call results
// ============================================================================
export const TOOL_RESULT_STATUSES = {
  PENDING: "pending",
  SUCCESS: "success",
  ERROR: "error",
} as const;

export type ToolResultStatus =
  (typeof TOOL_RESULT_STATUSES)[keyof typeof TOOL_RESULT_STATUSES];

// ============================================================================
// TOOL-CALL EXPANSION SECTIONS - Expandable generic tool-call content
// ============================================================================
export const TOOL_CALL_EXPANSION_SECTIONS = {
  PARAMS: "params",
  OUTPUT: "output",
  ERROR: "error",
  RAW: "raw",
  APPEND_STEP_PROMPTS: "appendStepPrompts",
  LIST_HARNESS_MODELS: "listHarnessModels",
  /** A subagent spawn card's prompt; its response uses OUTPUT / ERROR. */
  SUBAGENT_PROMPT: "subagentPrompt",
} as const;

export type ToolCallExpansionSection =
  | (typeof TOOL_CALL_EXPANSION_SECTIONS)[keyof typeof TOOL_CALL_EXPANSION_SECTIONS]
  | `readOutputStep:${number}`;

export const READ_OUTPUT_EXPANSION_SECTION_PREFIX = "readOutputStep:" as const;
export function readOutputExpansionSection(
  stepIndex: number
): ToolCallExpansionSection {
  return `${READ_OUTPUT_EXPANSION_SECTION_PREFIX}${stepIndex}`;
}

// ============================================================================
// BASH OUTPUT EXPANSION SECTIONS - Expandable shell command content
// ============================================================================
export const BASH_OUTPUT_EXPANSION_SECTIONS = {
  COMMAND: "command",
  OUTPUT: "output",
  ERROR: "error",
} as const;

export type BashOutputExpansionSection =
  (typeof BASH_OUTPUT_EXPANSION_SECTIONS)[keyof typeof BASH_OUTPUT_EXPANSION_SECTIONS];

// ============================================================================
// RUN SUMMARY CACHE STATUSES - Async status for cached run summaries
// ============================================================================
export const RUN_SUMMARY_CACHE_STATUSES = {
  LOADING: "loading",
  LOADED: "loaded",
  ERROR: "error",
} as const;

export type RunSummaryCacheStatus =
  (typeof RUN_SUMMARY_CACHE_STATUSES)[keyof typeof RUN_SUMMARY_CACHE_STATUSES];

// ============================================================================
// KEYBOARD KEYS - Shared browser keyboard event key values
// ============================================================================
export const KEYBOARD_KEYS = {
  DELETE: "Delete",
  ENTER: "Enter",
  ESCAPE: "Escape",
  F3: "F3",
  ARROW_UP: "ArrowUp",
  ARROW_DOWN: "ArrowDown",
  ARROW_LEFT: "ArrowLeft",
  ARROW_RIGHT: "ArrowRight",
  HOME: "Home",
  END: "End",
  PAGE_UP: "PageUp",
  PAGE_DOWN: "PageDown",
  BACKSPACE: "Backspace",
  TAB: "Tab",
  SPACE: " ",
} as const;

// ============================================================================
// PICKER SHORTCUTS - Alt (workflow) / Alt+Shift (step) property pickers
// ============================================================================
export const PICKER_SHORTCUT_TARGETS = {
  WORKFLOW_HARNESS: "workflowHarness",
  WORKFLOW_MODEL: "workflowModel",
  WORKFLOW_RESUME: "workflowResume",
  STEP_HARNESS: "stepHarness",
  STEP_MODEL: "stepModel",
  STEP_RESUME: "stepResume",
} as const;

export type PickerShortcutTarget =
  (typeof PICKER_SHORTCUT_TARGETS)[keyof typeof PICKER_SHORTCUT_TARGETS];

/**
 * An Alt (Option on macOS) or Alt+Shift keyboard shortcut. Every dashboard
 * shortcut that opens a picker or a panel is one of these, so Ctrl/Cmd stay
 * free for the host (VS Code or the browser) even while the dashboard has
 * focus. See dev/reference/KEYBOARD_SHORTCUTS.md.
 */
export interface AltShortcutBinding {
  /**
   * `KeyboardEvent.code`, not `key`: Option+letter on macOS types a symbol
   * (Option+M is "µ"), so `key` never equals the letter there.
   */
  code: string;
  /** The letter shown in shortcut labels. */
  letter: string;
  /** Shift selects the step-level target; plain Alt the workflow-level one. */
  shift: boolean;
}

/**
 * Opens a focused workflow step row's drill-in target (its child run or its
 * definition). Row-local: handled by the focused row's own `onKeyDown`, never
 * registered on the window.
 */
export const SUB_WORKFLOW_OPEN_SHORTCUT: AltShortcutBinding = {
  code: "Enter",
  letter: "Enter",
  shift: false,
};

export const PICKER_SHORTCUT_BINDINGS: Record<
  PickerShortcutTarget,
  AltShortcutBinding
> = {
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_HARNESS]: {
    code: "KeyH",
    letter: "H",
    shift: false,
  },
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_MODEL]: {
    code: "KeyM",
    letter: "M",
    shift: false,
  },
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_RESUME]: {
    code: "KeyR",
    letter: "R",
    shift: false,
  },
  [PICKER_SHORTCUT_TARGETS.STEP_HARNESS]: {
    code: "KeyH",
    letter: "H",
    shift: true,
  },
  [PICKER_SHORTCUT_TARGETS.STEP_MODEL]: {
    code: "KeyM",
    letter: "M",
    shift: true,
  },
  [PICKER_SHORTCUT_TARGETS.STEP_RESUME]: {
    code: "KeyR",
    letter: "R",
    shift: true,
  },
};

/**
 * How long a picker shortcut request stays claimable. A request can outlive
 * the press only while its picker mounts (the workflow properties panel
 * expanding, a footer popup opening); one nothing claimed in that window is
 * ignored rather than popping a picker open on some later, unrelated mount.
 */
export const PICKER_SHORTCUT_REQUEST_TTL_MS = 3000;

/**
 * Panels and app views one Alt shortcut opens and closes (see
 * dev/reference/KEYBOARD_SHORTCUTS.md). As with the pickers, plain Alt acts
 * on the workflow and Alt+Shift on the step being edited.
 */
export const PANEL_SHORTCUT_TARGETS = {
  STEPS: "steps",
  STEP_EDITOR: "stepEditor",
  OUTPUT: "output",
  WORKFLOW_PROPERTIES: "workflowProperties",
  PROMPT_PROPERTIES: "promptProperties",
  GLOBAL_SETTINGS: "globalSettings",
  HISTORY_SEARCH: "historySearch",
  WORKSPACE_VIEWER: "workspaceViewer",
} as const;

export type PanelShortcutTarget =
  (typeof PANEL_SHORTCUT_TARGETS)[keyof typeof PANEL_SHORTCUT_TARGETS];

/**
 * Letters to stay off: E and F open Chrome's own menu on Windows (the browser
 * dashboard cannot claim them), and E, I, N and U are dead keys with Option on
 * a US Mac layout.
 */
export const PANEL_SHORTCUT_BINDINGS: Record<
  PanelShortcutTarget,
  AltShortcutBinding
> = {
  [PANEL_SHORTCUT_TARGETS.STEPS]: { code: "KeyS", letter: "S", shift: false },
  [PANEL_SHORTCUT_TARGETS.STEP_EDITOR]: {
    code: "KeyS",
    letter: "S",
    shift: true,
  },
  [PANEL_SHORTCUT_TARGETS.OUTPUT]: { code: "KeyO", letter: "O", shift: false },
  [PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES]: {
    code: "KeyP",
    letter: "P",
    shift: false,
  },
  [PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES]: {
    code: "KeyP",
    letter: "P",
    shift: true,
  },
  [PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS]: {
    code: "KeyG",
    letter: "G",
    shift: false,
  },
  [PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH]: {
    code: "KeyK",
    letter: "K",
    shift: false,
  },
  [PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER]: {
    code: "KeyX",
    letter: "X",
    shift: false,
  },
};

/** Friendly host-OS tag detected client-side from `navigator`, distinct from Node's `process.platform`. */
export const UI_PLATFORMS = {
  WINDOWS: "windows",
  MAC: "mac",
  LINUX: "linux",
} as const;

export type UiPlatform = (typeof UI_PLATFORMS)[keyof typeof UI_PLATFORMS];

/** How each detected host OS is named in user-facing text. */
export const UI_PLATFORM_LABELS: Record<UiPlatform, string> = {
  [UI_PLATFORMS.WINDOWS]: "Windows",
  [UI_PLATFORMS.MAC]: "macOS",
  [UI_PLATFORMS.LINUX]: "Linux",
};

/** Visual variants supported by shared action buttons. */
export const BUTTON_VARIANTS = {
  PRIMARY: "primary",
  SECONDARY: "secondary",
} as const;

/** Workflow dropdown views shared by the status control and its panels. */
export const WORKFLOW_DROPDOWN_VIEWS = {
  WORKFLOWS: "workflows",
  RUNS: "runs",
} as const;

/** The New split button's menu items (`SplitButtonOption.value`, also their React key). */
export const WORKFLOW_CONTROLS_MENU_VALUES = {
  FROM_TEMPLATE: "from-template",
  LOAD_FILE: "load-file",
  IMPORT_RUN: "import-run",
  QUEUE_FILE: "queue-file",
  QUEUE_SUB_WORKFLOW: "queue-sub-workflow",
  DUPLICATE_WORKFLOW: "duplicate-workflow",
} as const;

/** File-picker modes used by workflow load and queue actions. */
export const WORKFLOW_FILE_PICKER_MODES = {
  LOAD: "load",
  IMPORT_RUN: "import-run",
} as const;

/** The workflow dropdown's pinned sections, which the user can collapse. */
export const WORKFLOW_LIST_SECTIONS = {
  RUNNING: "running",
  SCHEDULED: "scheduled",
} as const;

export type WorkflowListSection =
  (typeof WORKFLOW_LIST_SECTIONS)[keyof typeof WORKFLOW_LIST_SECTIONS];

/** Row categories used by the unified workflow dropdown list. */
export const WORKFLOW_ROW_KINDS = {
  RUNNING: "running",
  RECENT: "recent",
} as const;

/** Layout tiers used by workflow dropdown rows. */
export const WORKFLOW_ROW_TIERS = {
  STACKED: "stacked",
  COMPACT: "compact",
} as const;

/**
 * How a compact count badge (step progress, token usage) is laid out:
 * on one line, or as short lines stacked for a narrow rail or pull tab.
 */
export const COUNT_LAYOUTS = {
  INLINE: "inline",
  STACKED: "stacked",
} as const;

export type CountLayout = (typeof COUNT_LAYOUTS)[keyof typeof COUNT_LAYOUTS];

/** Mobile steps drawer presentation modes. */
export const MOBILE_STEPS_MODES = {
  SIDEBAR: "sidebar",
  FULLWIDTH: "fullwidth",
} as const;

/** Transient feedback states for the developer UX snapshot button. */
export const UX_SNAPSHOT_STATUSES = {
  IDLE: "idle",
  CAPTURING: "capturing",
  SAVED: "saved",
  ERROR: "error",
} as const;

// ============================================================================
// INHERIT DEFAULT OPTION - UI sentinel for inherited settings
// ============================================================================
export const INHERIT_DEFAULT_OPTION = "default" as const;

// ============================================================================
// NONE OPTION - UI sentinel for explicitly disabled inherited settings
// ============================================================================
export const NONE_OPTION = "none" as const;

// ============================================================================
// CUSTOM SHELL OPTION - Shell-picker sentinel that reveals a free-text path
// input instead of selecting a shell. Shared by the Terminal settings picker
// and the per-script `shell` picker so neither invents its own sentinel.
// ============================================================================
export const CUSTOM_SHELL_OPTION = "__custom__" as const;

// ============================================================================
// ATOMIC REFERENCE KINDS - Atomic file/context references across UI layers
// ============================================================================
export const ATOMIC_REFERENCE_KINDS = {
  FILE: "file",
  DIRECTORY: "directory",
  SYMBOL: "symbol",
  LINE_RANGE: "lineRange",
  GIT: "git",
  PRIOR_CONTEXT: "priorContext",
  SKILL: "skill",
  MCP: "mcp",
  SECRET: "secret",
} as const;

export type AtomicReferenceKind =
  (typeof ATOMIC_REFERENCE_KINDS)[keyof typeof ATOMIC_REFERENCE_KINDS];

// ============================================================================
// WORKSPACE ENTRY KINDS - workspace/file-tree and related result kinds
// ============================================================================
export const WORKSPACE_ENTRY_KINDS = {
  FILE: "file",
  DIRECTORY: "directory",
  CONTENT: "content",
} as const;

export type WorkspaceEntryKind =
  (typeof WORKSPACE_ENTRY_KINDS)[keyof typeof WORKSPACE_ENTRY_KINDS];

export type WorkspaceFileTreeEntryKind = Exclude<
  WorkspaceEntryKind,
  typeof WORKSPACE_ENTRY_KINDS.CONTENT
>;

/** Which files a lone-path completion query lists: prompt files, or workflow files (`getCtrlYokeFileKind`). */
export const PATH_QUERY_FILE_SETS = {
  PROMPT: "prompt",
  WORKFLOW: "workflow",
} as const;

export type PathQueryFileSet =
  (typeof PATH_QUERY_FILE_SETS)[keyof typeof PATH_QUERY_FILE_SETS];

/** Lifecycle states exposed by the workspace file completion index. */
export const WORKSPACE_FILE_INDEX_STATES = {
  BUILDING: "building",
  READY: "ready",
  DEGRADED: "degraded",
} as const;

export type WorkspaceFileIndexState =
  (typeof WORKSPACE_FILE_INDEX_STATES)[keyof typeof WORKSPACE_FILE_INDEX_STATES];

/** Watcher events consumed by the workspace file completion index. */
export const WORKSPACE_FILE_CHANGE_KINDS = {
  CREATE: "create",
  CHANGE: "change",
  DELETE: "delete",
} as const;

export type WorkspaceFileChangeKind =
  (typeof WORKSPACE_FILE_CHANGE_KINDS)[keyof typeof WORKSPACE_FILE_CHANGE_KINDS];

/** Git ref labels rendered by the workspace commit graph. */
export const GIT_REF_LABEL_TYPES = {
  LOCAL_BRANCH: "localBranch",
  REMOTE_BRANCH: "remoteBranch",
  TAG: "tag",
  HEAD: "head",
} as const;

export type GitRefLabelType =
  (typeof GIT_REF_LABEL_TYPES)[keyof typeof GIT_REF_LABEL_TYPES];

/** Relative positions used when comparing commits with the checked-out HEAD. */
export const GIT_HEAD_RELATIONS = {
  AHEAD: "ahead",
  AT: "at",
  BEHIND: "behind",
} as const;

/** Clipboard operations supported by the workspace explorer. */
export const CLIPBOARD_OPERATIONS = {
  COPY: "copy",
  CUT: "cut",
} as const;

/** Directions supported by the run-history adjacent navigation controls. */
export const RUN_NAVIGATION_DIRECTIONS = {
  NEWER: "newer",
  OLDER: "older",
} as const;

// ============================================================================
// TEMPLATE VARIABLE TYPES - Input control types for template variables
// ============================================================================
export const TEMPLATE_VARIABLE_TYPES = {
  TEXT: "text",
  FILE: WORKSPACE_ENTRY_KINDS.FILE,
  DIRECTORY: WORKSPACE_ENTRY_KINDS.DIRECTORY,
  SELECT: "select",
  HARNESS: "harness",
  MODEL: "model",
} as const;

/** Tabs for the two input shapes in the shared MCP server form. */
export const MCP_FORM_TABS = {
  STDIO: "stdio",
  REMOTE: "remote",
} as const;

export type TemplateVariableType =
  (typeof TEMPLATE_VARIABLE_TYPES)[keyof typeof TEMPLATE_VARIABLE_TYPES];

// ============================================================================
// WORKSPACE VIEWER - Shared hosted viewer tab and search scope values
// ============================================================================
export const WORKSPACE_VIEWER_TABS = {
  EXPLORER: "explorer",
  SOURCE_CONTROL: "sourceControl",
  SEARCH: "search",
} as const;

export type WorkspaceViewerTab =
  (typeof WORKSPACE_VIEWER_TABS)[keyof typeof WORKSPACE_VIEWER_TABS];

export const WORKSPACE_SEARCH_SCOPES = {
  FILES: "files",
  CONTENT: "content",
  BOTH: "both",
} as const;

export type WorkspaceSearchScope =
  (typeof WORKSPACE_SEARCH_SCOPES)[keyof typeof WORKSPACE_SEARCH_SCOPES];

// ============================================================================
// SNAPSHOT STRATEGIES - Workspace snapshot strategy values
// ============================================================================
export const SNAPSHOT_STRATEGIES = {
  GIT: "git",
  FILESYSTEM: "filesystem",
} as const;

/**
 * Why a workspace snapshot capture gave up before covering the whole tree.
 * The first three are the filesystem walk's budget limits; `aborted` means the
 * run was stopped while the capture was in progress.
 */
export const SNAPSHOT_UNAVAILABLE_REASONS = {
  FILE_COUNT: "fileCount",
  BYTES_READ: "bytesRead",
  DEADLINE: "deadline",
  ABORTED: "aborted",
} as const;

// ============================================================================
// SNAPSHOT BASE SOURCES - Provenance for modified-file snapshot diffs
// ============================================================================
export const SNAPSHOT_BASE_SOURCES = {
  GIT_HEAD: "gitHead",
  CAPTURED_BEFORE: "capturedBefore",
} as const;

// ============================================================================
// UNDO FILE ACTIONS - File restoration action discriminants
// ============================================================================
export const UNDO_FILE_ACTIONS = {
  DELETE: "delete",
  RESTORE_CONTENT: "restore-content",
  REVERSE_PATCH: "reverse-patch",
} as const;

// ============================================================================
// UNDO/REDO DIRECTIONS - Direction discriminants for history actions
// ============================================================================
export const UNDO_REDO_DIRECTIONS = {
  UNDO: "undo",
  REDO: "redo",
} as const;

export type UndoRedoDirection =
  (typeof UNDO_REDO_DIRECTIONS)[keyof typeof UNDO_REDO_DIRECTIONS];

// ============================================================================
// TEMP FILE CATEGORIES - Category discriminants for categorized prompt temp files
// ============================================================================
export const TEMP_FILE_CATEGORIES = {
  AGENT: "agent",
  SECRETS: "secrets",
  SKILLS: "skills",
  CONTEXT: "context",
  EXCERPTS: "excerpts",
  PROMPT: "prompt",
} as const;

export type TempFileCategory =
  (typeof TEMP_FILE_CATEGORIES)[keyof typeof TEMP_FILE_CATEGORIES];

// ============================================================================
// WORKFLOW ATTEMPT COMMANDS - command values for WorkflowAttemptCommand type
// ============================================================================
export const WORKFLOW_ATTEMPT_COMMANDS = {
  BEGIN: "beginAttempt",
  SCHEDULE_RETRY: "scheduleRetry",
  COMPLETE: "completeAttempt",
  FAIL: "failAttempt",
  CANCEL: "cancelAttempt",
} as const;

// ============================================================================
// DEFAULT WORKFLOW NAME - Placeholder used when no workflow has been named
// ============================================================================
export const DEFAULT_WORKFLOW_NAME = "New Workflow";

// ============================================================================
// SETTING SCOPES - VS Code config scope values (workspace or user)
// ============================================================================
export const SETTING_SCOPES = {
  USER: "user",
  WORKSPACE: "workspace",
  DEFAULT: "default",
} as const;

/** Setting source for a value supplied by `ctrlyoke server` command-line flags. */
export const SETTING_SOURCE_CLI = "cli" as const;

export const SETTING_WRITE_SCOPE_LABELS: Record<SettingWriteScope, string> = {
  [SETTING_SCOPES.USER]: "User",
  [SETTING_SCOPES.WORKSPACE]: "Workspace",
};

/** Where the Save as preset dialog can store a step preset. */
export const STEP_PRESET_SAVE_TARGETS = {
  WORKFLOW: "workflow",
  USER: SETTING_SCOPES.USER,
  WORKSPACE: SETTING_SCOPES.WORKSPACE,
} as const;

export type StepPresetSaveTarget =
  (typeof STEP_PRESET_SAVE_TARGETS)[keyof typeof STEP_PRESET_SAVE_TARGETS];

export const STEP_PRESET_SAVE_TARGET_LABELS: Record<
  StepPresetSaveTarget,
  string
> = {
  [STEP_PRESET_SAVE_TARGETS.WORKFLOW]: "This workflow",
  [STEP_PRESET_SAVE_TARGETS.USER]: "User library",
  [STEP_PRESET_SAVE_TARGETS.WORKSPACE]: "Workspace library",
};

export type SettingScope = (typeof SETTING_SCOPES)[keyof typeof SETTING_SCOPES];
/** Scopes that accept writes — workspace or user (excludes the read-only "default" tier) */
export type SettingWriteScope = Exclude<
  SettingScope,
  typeof SETTING_SCOPES.DEFAULT
>;

/** Workspace-relative path of the workspace-scope settings file, used by the
 * "Open settings file" action's hosted-browser transport. */
export const WORKSPACE_SETTINGS_RELATIVE_PATH = ".ctrlyoke/settings.json";
/**
 * Fixed sentinel the hosted-browser client sends to request the user-scope
 * settings.json (`~/.ctrlyoke/settings.json`). That file lives outside every
 * workspace root, so the client can never construct its real path itself —
 * the server recognizes this sentinel and resolves it via `configService`.
 * Never a real filesystem path.
 */
export const USER_SETTINGS_VIEWER_SENTINEL_PATH = "~/.ctrlyoke/settings.json";

/** States exposed by the secret registry. Values are never part of these states. */
export const SECRET_REGISTRY_STATES = {
  MANAGED_AND_SET: "managed-and-set",
  FROM_ENVIRONMENT_AND_DETECTED: "from-environment-and-detected",
  FROM_ENVIRONMENT_AND_NOT_FOUND: "from-environment-and-not-found",
} as const;

export type SecretRegistryState =
  (typeof SECRET_REGISTRY_STATES)[keyof typeof SECRET_REGISTRY_STATES];

/** Results acknowledged by write-only secret registry operations. */
export const SECRET_REGISTRY_ACTION_STATES = {
  SET: "set",
  DELETED: "deleted",
} as const;

export type SecretRegistryActionState =
  (typeof SECRET_REGISTRY_ACTION_STATES)[keyof typeof SECRET_REGISTRY_ACTION_STATES];

// ============================================================================
// DISCOVERY SOURCES - Origin labels for discovered agent/skill files
// Distinct from SETTING_SCOPES: these describe where a file was found,
// not which settings tier owns it.
// ============================================================================
export const DISCOVERY_SOURCES = {
  /** Immutable agents included with the ctrlyoke installation. */
  BUILT_IN: "built-in",
  USER: "user",
  WORKSPACE: "workspace",
  /** Files found in the .ctrlyoke/agents/ dir — ctrlyoke-exclusive, not scraped by harnesses */
  WORKSPACE_CTRLYOKE: "workspace-ctrlyoke",
} as const;

export type DiscoverySource =
  (typeof DISCOVERY_SOURCES)[keyof typeof DISCOVERY_SOURCES];

// ============================================================================
// HARNESS FILE TYPES - File type discriminants for the harness file manager
// ============================================================================
export const HARNESS_FILE_TYPES = {
  AGENT: "agent",
  SKILL: "skill",
} as const;

export type HarnessFileType =
  (typeof HARNESS_FILE_TYPES)[keyof typeof HARNESS_FILE_TYPES];

// ============================================================================
// FOOTER PICKERS - Footer quick-picker panel identifiers
// ============================================================================
export const FOOTER_PICKERS = {
  HARNESS: "harness",
  MODEL: "model",
  AGENT: "agent",
  SKILLS: "skills",
  PERMISSIONS: "permissions",
  CONTEXT: "context",
  EXECUTION_MODE: "executionMode",
  STEP_TYPE: "stepType",
} as const;

export type FooterPicker = (typeof FOOTER_PICKERS)[keyof typeof FOOTER_PICKERS];

// ============================================================================
// SPECIAL TARGET IDS - Non-harness targets in the harness file manager
// ============================================================================
export const SPECIAL_TARGET_IDS = {
  CTRLYOKE: "ctrlyoke",
  VSCODE: "vscode",
  AGENTS: "agents",
} as const;

// ============================================================================
// MCP SERVER IDS - Built-in server identifiers used in workflow properties
// ============================================================================
export const MCP_SERVER_IDS = {
  CTRLYOKE: "ctrlyoke",
  CTRLYOKE_COMMIT: "ctrlyoke-commit",
} as const;

export const MCP_CALL_VIA = {
  SKILL: "skill",
} as const;
export type McpCallVia = (typeof MCP_CALL_VIA)[keyof typeof MCP_CALL_VIA];

// Built-in skill identifiers. Keep these stable because workflows may refer
// to them by name before a future settings-driven registry exists.
export const MCP_SKILL_NAMES = {
  TOOLS: "ctrlyoke-mcp-tools",
  COORDINATION: "ctrlyoke-coordination-tools",
  COMMIT_MESSAGE: "ctrlyoke-commit-message-tool",
} as const;

// Built-in skill teaching ctrlyoke's inline reference syntax. The bundled
// agents declare it in their frontmatter `skills:` so it attaches with them.
export const REFERENCE_SYNTAX_SKILL_NAME = "ctrlyoke-syntax";

// ============================================================================
// EXTENSION IDENTIFIERS - Development and packaged extension identity values
// ============================================================================
export const EXTENSION_IDENTIFIERS = {
  ID: "fuzzynova.ctrlyoke",
  PACKAGE_NAME: "ctrlyoke",
} as const;

// Explicit ctrlyoke prompt references. Plain slash commands remain harness-native.
export const CTRLYOKE_SLASH_TOKEN_KINDS = {
  SKILL: ATOMIC_REFERENCE_KINDS.SKILL,
  MCP: ATOMIC_REFERENCE_KINDS.MCP,
} as const;

export type CtrlYokeSlashTokenKind =
  (typeof CTRLYOKE_SLASH_TOKEN_KINDS)[keyof typeof CTRLYOKE_SLASH_TOKEN_KINDS];

// ============================================================================
// TYPE HELPERS - For TypeScript type safety
// ============================================================================
export type MessageType = (typeof MESSAGE_TYPES)[keyof typeof MESSAGE_TYPES];

/** Replies consumed by request-scoped window listeners instead of the router. */
export const WINDOW_LISTENER_REPLY_TYPES: ReadonlySet<MessageType> = new Set([
  MESSAGE_TYPES.COMPLETIONS_RESPONSE,
  MESSAGE_TYPES.CONTEXT_REFS_VALIDATION,
  MESSAGE_TYPES.PASTED_IMAGE_SAVED,
  MESSAGE_TYPES.DROPPED_FILE_SAVED,
  MESSAGE_TYPES.DROPPED_URI_RESOLVED,
  MESSAGE_TYPES.OUTPUT_SNAPSHOT_SAVED,
  MESSAGE_TYPES.FILE_PREVIEW_URI_RESPONSE,
  MESSAGE_TYPES.EXTERNAL_FILE_ACCESS_RESULT,
  MESSAGE_TYPES.DASHBOARD_HOST_ACTION_RESULT,
  MESSAGE_TYPES.ATTACHMENT_TOKEN_COUNTS_RESPONSE,
  MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
  MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
  MESSAGE_TYPES.BRANCH_LIST_RESPONSE,
  MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_RESPONSE,
  MESSAGE_TYPES.PERMISSION_COMPLETIONS_RESPONSE,
  MESSAGE_TYPES.FILE_REF_VALIDATION,
  MESSAGE_TYPES.SCRIPT_COMPLETIONS_RESPONSE,
]);

export type ExecutionState =
  (typeof EXECUTION_STATES)[keyof typeof EXECUTION_STATES];
export type StepStatus = (typeof STEP_STATUS)[keyof typeof STEP_STATUS];

/**
 * Display status of a superseded step attempt that recorded no failure. Not a
 * step status: an unmet end condition retries a turn that finished normally.
 */
export const STEP_ATTEMPT_RETRIED_STATUS = "retried";
export type FinalStepPhase =
  (typeof FINAL_STEP_PHASES)[keyof typeof FINAL_STEP_PHASES];
export type HarnessId = (typeof HARNESS_IDS)[keyof typeof HARNESS_IDS];

/**
 * Whether a resolved harness session can be resumed on this machine
 * (dev/implemented/RUN_EXPORT_PLAN.md §5.4). `MALFORMED` is decided by
 * `SessionValidator` before any probe; the other three come from a provider's
 * by-ID session-store probe.
 */
export const SESSION_AVAILABILITY = {
  AVAILABLE: "available",
  MISSING: "missing",
  UNKNOWN: "unknown",
  MALFORMED: "malformed",
} as const;
export type SessionAvailability =
  (typeof SESSION_AVAILABILITY)[keyof typeof SESSION_AVAILABILITY];
/** What `IHarnessAdapter.probeResumableSession` can report. */
export type SessionProbeResult = Exclude<
  SessionAvailability,
  typeof SESSION_AVAILABILITY.MALFORMED
>;

type HarnessMcpSourcePrefix<T extends string> = T extends `${infer Prefix}-cli`
  ? Prefix
  : never;
export type McpLocalSource =
  | `${typeof SPECIAL_TARGET_IDS.VSCODE}-${SettingWriteScope}`
  | `${HarnessMcpSourcePrefix<HarnessId>}-${SettingWriteScope}`;

/** Build the stable source key used for a local MCP discovery result. */
export function getMcpLocalSource(
  targetId: HarnessId | typeof SPECIAL_TARGET_IDS.VSCODE,
  scope: SettingWriteScope
): McpLocalSource {
  const sourcePrefix =
    targetId === SPECIAL_TARGET_IDS.VSCODE
      ? targetId
      : targetId.replace(/-cli$/, "");
  return `${sourcePrefix}-${scope}` as McpLocalSource;
}

export type ClaudeToolName =
  (typeof CLAUDE_TOOL_NAMES)[keyof typeof CLAUDE_TOOL_NAMES];
export type HarnessShareMetric =
  (typeof HARNESS_SHARE_METRICS)[keyof typeof HARNESS_SHARE_METRICS];
export type TokenTotalConfidence =
  (typeof TOKEN_TOTAL_CONFIDENCE)[keyof typeof TOKEN_TOTAL_CONFIDENCE];
export type WorkflowTokenCoverage =
  (typeof WORKFLOW_TOKEN_COVERAGE)[keyof typeof WORKFLOW_TOKEN_COVERAGE];
export type AttemptCostSource =
  (typeof ATTEMPT_COST_SOURCES)[keyof typeof ATTEMPT_COST_SOURCES];
export type RunOutcomeBucket =
  (typeof RUN_OUTCOME_BUCKETS)[keyof typeof RUN_OUTCOME_BUCKETS];
export type WorkspaceStatsBackfillState =
  (typeof WORKSPACE_STATS_BACKFILL_STATES)[keyof typeof WORKSPACE_STATS_BACKFILL_STATES];
export type AttemptCostConfidence =
  (typeof ATTEMPT_COST_CONFIDENCE)[keyof typeof ATTEMPT_COST_CONFIDENCE];
export type AttemptCostNoteCode =
  (typeof ATTEMPT_COST_NOTE_CODES)[keyof typeof ATTEMPT_COST_NOTE_CODES];
export type AttemptCostUnavailableReason =
  (typeof ATTEMPT_COST_UNAVAILABLE_REASONS)[keyof typeof ATTEMPT_COST_UNAVAILABLE_REASONS];
export type AttemptCostCacheRelationship =
  (typeof ATTEMPT_COST_CACHE_RELATIONSHIPS)[keyof typeof ATTEMPT_COST_CACHE_RELATIONSHIPS];
export type AttemptCostReasoningRelationship =
  (typeof ATTEMPT_COST_REASONING_RELATIONSHIPS)[keyof typeof ATTEMPT_COST_REASONING_RELATIONSHIPS];
export type HarnessQuotaSource =
  (typeof HARNESS_QUOTA_SOURCES)[keyof typeof HARNESS_QUOTA_SOURCES];
export type HarnessUsageWindowKind =
  (typeof HARNESS_USAGE_WINDOW_KINDS)[keyof typeof HARNESS_USAGE_WINDOW_KINDS];
export type HarnessObservedPeriod =
  (typeof HARNESS_OBSERVED_PERIODS)[keyof typeof HARNESS_OBSERVED_PERIODS];
export type HarnessUsageConfidence =
  (typeof HARNESS_USAGE_CONFIDENCE)[keyof typeof HARNESS_USAGE_CONFIDENCE];
export type HarnessUsageUnit =
  (typeof HARNESS_USAGE_UNITS)[keyof typeof HARNESS_USAGE_UNITS];
export type PreviewScope = (typeof PREVIEW_SCOPES)[keyof typeof PREVIEW_SCOPES];
export type PreviewMutationScope =
  (typeof PREVIEW_MUTATION_SCOPES)[keyof typeof PREVIEW_MUTATION_SCOPES];
export type PreviewStatus =
  (typeof PREVIEW_STATUSES)[keyof typeof PREVIEW_STATUSES];
export type PreviewStepType =
  (typeof PREVIEW_STEP_TYPES)[keyof typeof PREVIEW_STEP_TYPES];
export type PreviewPermissionAction =
  (typeof PREVIEW_PERMISSION_ACTIONS)[keyof typeof PREVIEW_PERMISSION_ACTIONS];
export type PreviewPermissionRuleStatus =
  (typeof PREVIEW_PERMISSION_RULE_STATUSES)[keyof typeof PREVIEW_PERMISSION_RULE_STATUSES];
export type PreviewPropertySource =
  (typeof PREVIEW_PROPERTY_SOURCES)[keyof typeof PREVIEW_PROPERTY_SOURCES];
export type PreviewPromptCategory =
  (typeof PREVIEW_PROMPT_CATEGORIES)[keyof typeof PREVIEW_PROMPT_CATEGORIES];
export type PreviewTruncationReason =
  (typeof PREVIEW_TRUNCATION_REASONS)[keyof typeof PREVIEW_TRUNCATION_REASONS];
/**
 * All valid target IDs for the file manager — harness IDs plus special dirs.
 * "ctrlyoke" → .ctrlyoke/agents|skills (workspace) or ~/.ctrlyoke/agents|skills (user)
 * "agents"     → .agents|.agents/skills (workspace) or ~/.agents|~/.agents/skills (user)
 * "vscode"     → VS Code user prompts dir (user-only; Windows/macOS/Linux variants)
 */
export type AnyTargetId = HarnessId | "ctrlyoke" | "vscode" | "agents";
export type StatusMessageSeverity =
  (typeof STATUS_MESSAGE_SEVERITY)[keyof typeof STATUS_MESSAGE_SEVERITY];
export type ActionType = (typeof ACTION_TYPES)[keyof typeof ACTION_TYPES];
export type QueuePosition =
  (typeof QUEUE_POSITION)[keyof typeof QUEUE_POSITION];
export type FileOperationStatus =
  (typeof OPERATION_STATUS)[keyof typeof OPERATION_STATUS];
export type CliEventType =
  (typeof CLI_EVENT_TYPES)[keyof typeof CLI_EVENT_TYPES];
export type CliOutputMetadataKey =
  (typeof CLI_OUTPUT_METADATA_KEYS)[keyof typeof CLI_OUTPUT_METADATA_KEYS];
export type HarnessStatusString =
  (typeof HARNESS_STATUS_STRINGS)[keyof typeof HARNESS_STATUS_STRINGS];
export type HarnessVersionStatus =
  (typeof HARNESS_VERSION_STATUSES)[keyof typeof HARNESS_VERSION_STATUSES];
export type WebviewLogLevel = (typeof LOG_LEVELS)[keyof typeof LOG_LEVELS];
export type RunnerId = (typeof RUNNER_IDS)[keyof typeof RUNNER_IDS];
export type PriorContextKeyword =
  (typeof PRIOR_CONTEXT_KEYWORDS)[keyof typeof PRIOR_CONTEXT_KEYWORDS];
export type PriorContextItemType =
  (typeof PRIOR_CONTEXT_ITEM_TYPES)[keyof typeof PRIOR_CONTEXT_ITEM_TYPES];
export type GitChangeKind =
  (typeof GIT_CHANGE_KINDS)[keyof typeof GIT_CHANGE_KINDS];
export type EditorTargetKind =
  (typeof EDITOR_TARGET_KINDS)[keyof typeof EDITOR_TARGET_KINDS];
export type PromptEditorInsertMode =
  (typeof PROMPT_EDITOR_INSERT_MODES)[keyof typeof PROMPT_EDITOR_INSERT_MODES];
export type TerminalSessionStatus =
  (typeof TERMINAL_SESSION_STATUS)[keyof typeof TERMINAL_SESSION_STATUS];
export type TerminalEndReason =
  (typeof TERMINAL_END_REASONS)[keyof typeof TERMINAL_END_REASONS];
export type SessionKind = (typeof SESSION_KINDS)[keyof typeof SESSION_KINDS];
export type OutputHistoryKind =
  (typeof OUTPUT_HISTORY_KINDS)[keyof typeof OUTPUT_HISTORY_KINDS];
export type OutputActivityKind =
  (typeof OUTPUT_ACTIVITY_KINDS)[keyof typeof OUTPUT_ACTIVITY_KINDS];
export type SnapshotStrategy =
  (typeof SNAPSHOT_STRATEGIES)[keyof typeof SNAPSHOT_STRATEGIES];
export type SnapshotUnavailableReason =
  (typeof SNAPSHOT_UNAVAILABLE_REASONS)[keyof typeof SNAPSHOT_UNAVAILABLE_REASONS];
export type SnapshotBaseSource =
  (typeof SNAPSHOT_BASE_SOURCES)[keyof typeof SNAPSHOT_BASE_SOURCES];
export type UndoFileAction =
  (typeof UNDO_FILE_ACTIONS)[keyof typeof UNDO_FILE_ACTIONS];
export type WorkflowAttemptCommandValue =
  (typeof WORKFLOW_ATTEMPT_COMMANDS)[keyof typeof WORKFLOW_ATTEMPT_COMMANDS];
export type StepType = (typeof STEP_TYPES)[keyof typeof STEP_TYPES];
export type ConditionAction =
  (typeof CONDITION_ACTIONS)[keyof typeof CONDITION_ACTIONS];
export type CompareSource =
  (typeof COMPARE_SOURCES)[keyof typeof COMPARE_SOURCES];
export type ScriptOperator =
  (typeof SCRIPT_OPERATORS)[keyof typeof SCRIPT_OPERATORS];
export type WorkflowValidationWarningCode =
  (typeof WORKFLOW_VALIDATION_WARNING_CODES)[keyof typeof WORKFLOW_VALIDATION_WARNING_CODES];
export type ScriptOutputSource =
  (typeof SCRIPT_OUTPUT_SOURCES)[keyof typeof SCRIPT_OUTPUT_SOURCES];
export type ExecutionPhase =
  (typeof EXECUTION_PHASES)[keyof typeof EXECUTION_PHASES];

/** Resolve the timeline phase represented by a script output source. */
export function getExecutionPhaseForScriptOutputSource(
  source?: ScriptOutputSource
): ExecutionPhase {
  switch (source) {
    case SCRIPT_OUTPUT_SOURCES.PRE_CONDITION:
      return EXECUTION_PHASES.PRE_CONDITION;
    case SCRIPT_OUTPUT_SOURCES.END_CONDITION:
      return EXECUTION_PHASES.END_CONDITION;
    case SCRIPT_OUTPUT_SOURCES.WORKTREE_SETUP:
      return EXECUTION_PHASES.WORKTREE_SETUP;
    default:
      return EXECUTION_PHASES.PROMPT;
  }
}

/** Stable key for a live streaming buffer scoped to one full activity identity. */
export function getStreamingChunkKey(
  targetIndex: number,
  phase: ExecutionPhase = EXECUTION_PHASES.PROMPT,
  runIndex = 0,
  attemptIndex = 0,
  kind: OutputActivityKind = OUTPUT_ACTIVITY_KINDS.TEXT,
  targetKind:
    | typeof FINAL_STEP_PHASES.QUEUE
    | typeof FINAL_STEP_PHASES.FINAL_STEP = FINAL_STEP_PHASES.QUEUE
): string {
  return `${targetKind}:${targetIndex}:run:${runIndex}:attempt:${attemptIndex}:${phase}:${kind}`;
}

export interface StreamingChunkKeyTarget {
  targetKind: FinalStepPhase;
  targetIndex: number;
}

/** Parse a streaming chunk key produced by getStreamingChunkKey. */
export function parseStreamingChunkKey(
  key: string
): StreamingChunkKeyTarget | null {
  const match = new RegExp(
    `^(${FINAL_STEP_PHASES.QUEUE}|${FINAL_STEP_PHASES.FINAL_STEP}):(\\d+):run:\\d+:attempt:\\d+:[^:]+:[^:]+$`
  ).exec(key);
  if (!match) return null;

  const targetKind = match[1];
  if (
    targetKind !== FINAL_STEP_PHASES.QUEUE &&
    targetKind !== FINAL_STEP_PHASES.FINAL_STEP
  ) {
    return null;
  }

  return {
    targetKind,
    targetIndex: Number(match[2]),
  };
}

/** Preserve legacy prompt keys while separating condition execution phases. */
export function getExecutionPhaseKeySuffix(phase?: ExecutionPhase): string {
  return phase && phase !== EXECUTION_PHASES.PROMPT ? `:phase:${phase}` : "";
}

/**
 * True when a phase is the step's own prompt/script execution rather than a
 * condition or setup script that shares the same step index. Absent means the
 * default prompt phase, so every consumer must fold `undefined` in the same way.
 */
export function isPromptExecutionPhase(phase?: ExecutionPhase): boolean {
  return phase === undefined || phase === EXECUTION_PHASES.PROMPT;
}

export type RetryPromptPlaceholder =
  (typeof RETRY_PROMPT_PLACEHOLDERS)[keyof typeof RETRY_PROMPT_PLACEHOLDERS];

// VS Code command IDs registered by the extension
export const VSCODE_COMMANDS = {
  RESOLVE_OUTPUT_CAPTURE: "ctrlyoke.resolveOutputCapture",
  OPEN_SECRETS_SETTINGS: "ctrlyoke.openSecretsSettings",
  REVEAL_DIRECTORY: "ctrlyoke.revealDirectory",
  REVIEW_WORKSPACE_SETTINGS_TRUST: "ctrlyoke.reviewWorkspaceSettingsTrust",
  ENABLE_SERVER: "ctrlyoke.enableServer",
  DISABLE_SERVER: "ctrlyoke.disableServer",
  RESTART_SERVER: "ctrlyoke.restartServer",
  REGENERATE_SERVER_TOKEN: "ctrlyoke.regenerateServerToken",
  ACTIVATE_PRO: "ctrlyoke.activatePro",
  ACTIVATE_OFFLINE_PRO: "ctrlyoke.activateOfflinePro",
  DEACTIVATE_PRO: "ctrlyoke.deactivatePro",
  MANAGE_LICENSE: "ctrlyoke.manageLicense",
  INSTALL_CLI: "ctrlyoke.installCli",
  SEARCH_HISTORY: "ctrlyoke.searchHistory",
  ADD_EDITOR_COMMIT_TO_PROMPT_EDITOR: "ctrlyoke.addEditorCommitToPromptEditor",
  GENERATE_COMMIT_MESSAGE: "ctrlyoke.generateCommitMessage",
  CANCEL_COMMIT_MESSAGE_GENERATION: "ctrlyoke.cancelCommitMessageGeneration",
  REFRESH_HARNESS_USAGE: "ctrlyoke.refreshHarnessUsage",
  REFRESH_WORKSPACE_STATS: "ctrlyoke.refreshWorkspaceStats",
  OPEN_WORKTREE: "ctrlyoke.openWorktree",
  VIEW_WORKTREE_DIFF: "ctrlyoke.viewWorktreeDiff",
  MERGE_WORKTREE: "ctrlyoke.mergeWorktree",
  MANAGE_WORKTREES: "ctrlyoke.manageWorktrees",
  OPEN_WORKTREE_OWNER: "ctrlyoke.openWorktreeOwner",
  SELECT_PROMPT_FILE: "ctrlyoke.selectPromptFile",
  OPEN_PANEL: "ctrlyoke.openPanel",
  SHOW_OUTPUT_PANEL: "ctrlyoke.showOutputPanel",
  OPEN_GIT_CHANGE: "ctrlyoke.openGitChange",
  OPEN_FILE_WITH_SELECTION: "ctrlyoke.openFileWithSelection",
  CONFIRM_EXTERNAL_FILE_TRUST: "ctrlyoke.confirmExternalFileTrust",
  OPEN_UNSEEN_FAILED_RUN: "ctrlyoke.openUnseenFailedRun",
  RETRY_HARNESS_DETECTION: "ctrlyoke.retryHarnessDetection",
  RELOAD_WINDOW: "workbench.action.reloadWindow",
} as const;

// Built-in VS Code Git extension command IDs that ctrlyoke invokes to open
// native diff UI (verified against the vscode.git extension command surface).
// `git.viewCommit` resolves its first arg to a repository, so invoke it as
// executeCommand(VIEW_COMMIT, Uri.file(workspaceRoot), commitHash).
export const VSCODE_GIT_COMMANDS = {
  VIEW_COMMIT: "git.viewCommit", // commit's multi-file diff in the native viewer
  VIEW_CHANGES: "git.viewChanges", // working-tree changes
  VIEW_STAGED_CHANGES: "git.viewStagedChanges", // staged changes
  CHANGES: "vscode.changes", // generic multi-file diff editor (used for stashes)
} as const;

// VS Code context keys set by the extension (used in package.json `when` clauses)
export const VSCODE_CONTEXT_KEYS = {
  GENERATING_COMMIT_MESSAGE: "ctrlyoke.generatingCommitMessage",
  HAS_QUEUED_STEPS: "ctrlyoke.hasQueuedSteps",
  // True once at least one harness CLI has been detected; completes the
  // Getting Started walkthrough's "verify a harness" step.
  HARNESS_DETECTED: "ctrlyoke.harnessDetected",
} as const;
/**
 * Rejection messages for keys an inline workflow definition may not carry; each
 * is followed by the key. Run metadata is forbidden at every definition and
 * step boundary, the other keys (trust, file and run bookkeeping) only at a
 * definition's root.
 */
export const INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES = {
  RUNTIME: "Inline workflow definitions cannot contain run metadata",
  FILE_LEVEL:
    "Inline workflow definitions cannot declare file-level, trust or run-bookkeeping keys",
  RESOLVED_WORKFLOW:
    "resolvedWorkflow is written by ctrlyoke in run files only",
  RESOLVED_WORKFLOW_ON_INLINE:
    "resolvedWorkflow belongs only on a step whose workflow is a file path",
} as const;

export const INLINE_WORKFLOW_TEMPLATE_HARNESS_ERROR =
  "Inline harness template placeholders require _templateMeta on the outermost file";

/**
 * Pointer to the way a definition reads its parent's output, appended to the
 * messages that tell an author their local reference has nothing to read.
 */
export const INLINE_WORKFLOW_PARENT_HINT =
  "use $parent:previous to read the parent's output";

/**
 * A single-step inline definition has no earlier step, so any local reference
 * to prior output addresses the parent run. Each message follows the prefix.
 */
export const INLINE_WORKFLOW_BOUNDARY_MESSAGES = {
  PREFIX: "Inline sub-workflow starts a new run boundary",
  SESSION_ID:
    "numeric and final-pass sessionId references select parent-run sessions",
  PRIOR_CONTEXT:
    "numeric or relative priorContext selectors cannot cross into the child run",
  PROMPT_REFERENCES: `inline prior-context references cannot select parent-run output; ${INLINE_WORKFLOW_PARENT_HINT}`,
} as const;

/**
 * A multi-step inline definition is its own run, so a reference is judged
 * against the steps before it in that definition. Each message follows the
 * reference it names (`$step:5`, `sessionId: 2`).
 */
export const INLINE_WORKFLOW_REFERENCE_MESSAGES = {
  NO_EARLIER_STEP: `has no earlier step in this inline workflow to read; ${INLINE_WORKFLOW_PARENT_HINT}`,
  STEP_NOT_EARLIER: "does not refer to an earlier step of this inline workflow",
  FINAL_PASS_ONLY:
    "refers to a final-step pass, which only the inline workflow's final step has before it",
  ONLY_STEP_BEFORE: "only step 1 comes before this step",
  STEPS_BEFORE: "steps 1-{count} come before this step",
} as const;

/**
 * `$parent:step:N` and `priorContext: { parent: [N] }` name a step of the
 * workflow that launches the inline definition, which is known when it is
 * authored. Each message follows the reference it names.
 */
export const INLINE_WORKFLOW_PARENT_REFERENCE_MESSAGES = {
  STEP_NOT_EARLIER: "does not refer to an earlier step of the parent workflow",
  IN_OWN_GROUP:
    "refers to a step in the parent's parallel group that launches this inline workflow, which has not finished when it starts",
  NO_EARLIER_STEP: "the parent has no step before this inline workflow",
  ONLY_STEP_BEFORE: "only parent step 1 comes before this inline workflow",
  STEPS_BEFORE: "parent steps 1-{count} come before this inline workflow",
} as const;

/**
 * Why a path could not be carried into a copied inline definition
 * (`rebaseInlineDefinitionPaths`). The reference is left as written and
 * listed, so a confirmation can show it before anything is saved.
 */
export const UNRESOLVABLE_REFERENCE_REASONS = {
  /** A `./`/`../` reference whose source definition has no trusted file location. */
  NO_SOURCE_BASE: "noSourceBase",
  /** The target has no file base and the path is outside every workspace root. */
  OUTSIDE_WORKSPACE: "outsideWorkspace",
  /** A standalone prompt or workflow file path that does not resolve. */
  NOT_FOUND: "notFound",
} as const;

export type UnresolvableReferenceReason =
  (typeof UNRESOLVABLE_REFERENCE_REASONS)[keyof typeof UNRESOLVABLE_REFERENCE_REASONS];

/** Where `buildInlineCopy` took the definition it copied from. */
export const INLINE_COPY_SOURCE_KINDS = {
  /** The lineage's `originalFile`, which still exists and parses. */
  FILE: "file",
  /** The lineage's head working file (`latestRunRef` run, else the draft). */
  HEAD: "head",
} as const;

export type InlineCopySourceKind =
  (typeof INLINE_COPY_SOURCE_KINDS)[keyof typeof INLINE_COPY_SOURCE_KINDS];

/** Why `buildInlineCopy` refused to copy a lineage. */
export const INLINE_COPY_REFUSAL_CODES = {
  LINEAGE_NOT_FOUND: "lineageNotFound",
  DEFINITION_NOT_FOUND: "definitionNotFound",
  /** The head working file was changed outside ctrlyoke and is not trusted. */
  DEFINITION_UNTRUSTED: "definitionUntrusted",
  /** A file source does not exist, is not a file, or lies outside every trusted root. */
  FILE_NOT_FOUND: "fileNotFound",
  /** A file source exists but is not a workflow definition that parses. */
  FILE_UNPARSEABLE: "fileUnparseable",
  /** The request was not for the definition the client is viewing, or the host could not build it. */
  REQUEST_REFUSED: "requestRefused",
} as const;

export type InlineCopyRefusalCode =
  (typeof INLINE_COPY_REFUSAL_CODES)[keyof typeof INLINE_COPY_REFUSAL_CODES];

/** What a `COPY_INLINE_DEFINITION` request copies from (`source.kind`). */
export const INLINE_COPY_REQUEST_SOURCE_KINDS = {
  /** An existing workflow's lineage (Copy from existing…). */
  LINEAGE: "lineage",
  /** The workflow file the step names (Inline a copy). */
  FILE: "file",
} as const;
export type InlineCopyRequestSourceKind =
  (typeof INLINE_COPY_REQUEST_SOURCE_KINDS)[keyof typeof INLINE_COPY_REQUEST_SOURCE_KINDS];

/**
 * What a step save says about the copy source of the inline workflow it
 * writes (`inlineCopy.action`). A save without the field keeps the recorded
 * source: edits made inside the projection are the "local edits" Refresh
 * replaces.
 */
export const INLINE_COPY_PROVENANCE_ACTIONS = {
  /** The definition came from a confirmed copy or refresh of `source`. */
  RECORD: "record",
  /** The save replaced the definition without a copy (a File step, New inline workflow). */
  CLEAR: "clear",
} as const;
export type InlineCopyProvenanceAction =
  (typeof INLINE_COPY_PROVENANCE_ACTIONS)[keyof typeof INLINE_COPY_PROVENANCE_ACTIONS];

/** Which dashboard copy flow a copy request belongs to: the step editor's, or a queue action's. */
export const INLINE_COPY_TARGETS = {
  EDITOR: "editor",
  QUEUE: "queue",
} as const;
export type InlineCopyTarget =
  (typeof INLINE_COPY_TARGETS)[keyof typeof INLINE_COPY_TARGETS];

/** The two phases of an `EXTRACT_INLINE_DEFINITION` request (I12). */
export const INLINE_EXTRACT_PHASES = {
  /** Build the file and its report; writes nothing. */
  PREVIEW: "preview",
  /** Write the new file, then replace the wrapper's definition with its path. */
  COMMIT: "commit",
} as const;
export type InlineExtractPhase =
  (typeof INLINE_EXTRACT_PHASES)[keyof typeof INLINE_EXTRACT_PHASES];

/** Why an `EXTRACT_INLINE_DEFINITION` request was refused (`code`). */
export const INLINE_EXTRACT_REFUSAL_CODES = {
  /** The request was not for the definition the client is viewing, or names no inline wrapper. */
  REQUEST_REFUSED: "requestRefused",
  /** The target is not a workspace-relative `.ctrlyoke.yaml`/`.yml`/`.json` path inside the workspace. */
  INVALID_TARGET: "invalidTarget",
  /** A file already exists at the target; Extract never overwrites. */
  FILE_EXISTS: "fileExists",
  /** The parent's definition was changed outside ctrlyoke and is not trusted. */
  DEFINITION_UNTRUSTED: "definitionUntrusted",
  /** The parent's external-root restriction cannot be carried into a file unchanged. */
  TRUST_SCOPE_UNAVAILABLE: "trustScopeUnavailable",
  /** A reference has no valid spelling from the new file (`noSourceBase`, `outsideWorkspace`). */
  UNRESOLVABLE_REFERENCES: "unresolvableReferences",
  /** The parent edit was refused (a revision conflict, a started wrapper); the parent is unchanged. */
  COMMIT_REFUSED: "commitRefused",
  /** The new file could not be written. */
  WRITE_FAILED: "writeFailed",
} as const;
export type InlineExtractRefusalCode =
  (typeof INLINE_EXTRACT_REFUSAL_CODES)[keyof typeof INLINE_EXTRACT_REFUSAL_CODES];

/** `defaults.trustedExternalRoots`: agents get every folder the user trusts. */
export const TRUSTED_EXTERNAL_ROOTS_ALL = "all";

/** `defaults.trustedExternalRoots`: every trusted folder, these folders, or none. */
export type DefaultTrustedExternalRoots =
  typeof TRUSTED_EXTERNAL_ROOTS_ALL | string[] | null;

/** Choices the dashboard offers for `defaults.trustedExternalRoots`. */
export const DEFAULT_TRUSTED_ROOTS_MODES = {
  ALL: TRUSTED_EXTERNAL_ROOTS_ALL,
  NONE: TRUSTED_ROOTS_MODES.NONE,
  CUSTOM: TRUSTED_ROOTS_MODES.CUSTOM,
} as const;
export type DefaultTrustedRootsMode =
  (typeof DEFAULT_TRUSTED_ROOTS_MODES)[keyof typeof DEFAULT_TRUSTED_ROOTS_MODES];

/** How to allow a folder that a blocked reference points at. */
export const BLOCKED_EXTERNAL_ROOT_HINT =
  "To allow it, add the target folder to permissions.trustedExternalRoots, or, if defaults.trustedExternalRoots is a list or null, list the folder there";

/**
 * The external-root scope an extracted file carries (`report.trust.scope`),
 * from the parent's effective `trustedExternalRoots`. Approvals are never
 * transferred: a restricted root needs a decision under the new file's
 * identity unless agents already get it by default.
 */
export const INLINE_EXTRACT_TRUST_SCOPES = {
  /** The parent declares nothing, so the file omits the key: the folders agents get by default. */
  INHERIT: "inherit",
  /** The parent declares `null`: no external roots at all. */
  NONE: "none",
  /** The parent declares a list, which the file carries verbatim. */
  RESTRICTED: "restricted",
} as const;
export type InlineExtractTrustScope =
  (typeof INLINE_EXTRACT_TRUST_SCOPES)[keyof typeof INLINE_EXTRACT_TRUST_SCOPES];

/**
 * What an INLINE frame shows (design note §2.1): the projected definition, or
 * the child run its level resolved to on disk.
 */
export const INLINE_FRAME_MODES = {
  DEFINITION: "definition",
  RUN: "run",
} as const;
export type InlineFrameMode =
  (typeof INLINE_FRAME_MODES)[keyof typeof INLINE_FRAME_MODES];

/**
 * Refusal for opening a file-backed workflow step whose parent run has not
 * read its file yet: it has no definition to project until the run records one.
 */
export const INLINE_FILE_CHILD_NOT_RUN_MESSAGE =
  "This step has not read its file yet; open the file to edit it";

/** Refusal for saving a copy of an inline workflow whose wrapper its parent does not hold yet. */
export const INLINE_SAVE_UNCOMMITTED_MESSAGE =
  "This inline workflow has not been saved to its parent yet. Add a step to it, then save a copy.";

/** Refusal for a commit that changes a file child's `trustedExternalRoots` (phase 5 §5). */
export const INLINE_FILE_TRUSTED_ROOTS_READ_ONLY_MESSAGE =
  "A workflow file's trusted external roots are set by the file; this run's copy of it cannot change them";

/** Reasons an inline child-run address could not be shown as requested. */
export const INLINE_CHILD_RUN_NOTICES = {
  ATTEMPT_MISSING: "attemptMissing",
  RUN_DELETED: "runDeleted",
  /** A joined child's wrapper is gone from its parent run (phase 4, §4.2). */
  DEFINITION_MISSING: "definitionMissing",
} as const;

/**
 * The `definitionRevision` a run's timeline starts at: its manifest is seeded
 * with it and `RunOutputResolver` treats the manifest's `initialDefinition` as
 * this revision. A joined child's own timeline counter starts here too,
 * whatever revision its root run file is at (phase 4, §5.5).
 */
export const INITIAL_TIMELINE_REVISION = 1;
export type InlineChildRunNotice =
  (typeof INLINE_CHILD_RUN_NOTICES)[keyof typeof INLINE_CHILD_RUN_NOTICES];

/** The `INLINE_PROJECTION_VIEW.notice` text for each {@link INLINE_CHILD_RUN_NOTICES} value. */
export const INLINE_CHILD_RUN_NOTICE_MESSAGES: Record<
  InlineChildRunNotice,
  string
> = {
  [INLINE_CHILD_RUN_NOTICES.ATTEMPT_MISSING]:
    "The attempt you asked for no longer exists; showing the step's current run.",
  [INLINE_CHILD_RUN_NOTICES.RUN_DELETED]:
    "This step's run no longer exists, so its definition is shown.",
  [INLINE_CHILD_RUN_NOTICES.DEFINITION_MISSING]:
    "This run's step is missing from its parent run, so it is read-only.",
};

export const DESCENDANT_ATTENTION_LABELS = {
  awaitingInput: "A sub-workflow is waiting for input",
  paused: "A sub-workflow is paused",
  failed: "A sub-workflow failed",
} as const;

/**
 * The badge on a running dropdown row that is not a top-level run of its own
 * workflow: a Test run, or a sub-workflow continued on its own (its parent run
 * is not running, so it has no row to fold into).
 */
export const RUNNING_ROW_KIND_LABELS = {
  testRun: "Test",
  testRunOf: (workflowName: string) => `Test run of ${workflowName}`,
  testRunOfUnknown: "Test run of an inline workflow",
  subWorkflow: "Sub-workflow",
  subWorkflowOf: (workflowName: string) =>
    `Sub-workflow of ${workflowName}, running on its own`,
  subWorkflowOfUnknown: "Sub-workflow, running on its own",
} as const;

/** What a request to replace the `ctrlyoke server` process came to. */
export const PROCESS_REPLACEMENT_STATUSES = {
  /** This Node.js or platform has no `process.execve`. Nothing was stopped. */
  NOT_SUPPORTED: "not-supported",
  /** The check failed before the shutdown. The server is still running. */
  CHECK_FAILED: "check-failed",
  /** The server was already shutting down. */
  SHUTTING_DOWN: "shutting-down",
  /** `execve` returned, which only a test's stand-in does. */
  REPLACED: "replaced",
  /** The server has stopped and the process exits without being replaced. */
  STOPPED: "stopped",
} as const;

// ── Output bookmarks ────────────────────────────────────────────────────────

/**
 * Bookmark color ids. Stored instead of color values so a bookmark follows the
 * theme: `--vscode-charts-orange`, `--vscode-charts-purple`,
 * `--vscode-charts-red`, `--vscode-terminal-ansiCyan`, and
 * `--vscode-terminal-ansiMagenta`.
 */
export const OUTPUT_BOOKMARK_COLORS = {
  ORANGE: "orange",
  PURPLE: "purple",
  RED: "red",
  CYAN: "cyan",
  MAGENTA: "magenta",
} as const;
export type OutputBookmarkColor =
  (typeof OUTPUT_BOOKMARK_COLORS)[keyof typeof OUTPUT_BOOKMARK_COLORS];
export const DEFAULT_OUTPUT_BOOKMARK_COLOR: OutputBookmarkColor =
  OUTPUT_BOOKMARK_COLORS.ORANGE;

/** Length limits of a bookmark's stored text, in UTF-16 code units. */
export const OUTPUT_BOOKMARK_LIMITS = {
  NAME_MAX_CHARS: 80,
  SNIPPET_MAX_CHARS: 120,
} as const;

/** Why an output row cannot be bookmarked. */
export const OUTPUT_BOOKMARK_REFUSALS = {
  LIVE_STATUS: "liveStatus",
  NOT_RECORDED: "notRecorded",
  CHILD_RUN: "childRun",
  UNSUPPORTED_ROW: "unsupportedRow",
} as const;
export type OutputBookmarkRefusal =
  (typeof OUTPUT_BOOKMARK_REFUSALS)[keyof typeof OUTPUT_BOOKMARK_REFUSALS];
