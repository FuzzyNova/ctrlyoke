import { isRecord as isPlainObject } from "../utils/JsonTypeGuards";
import { pathsEqual } from "../utils/PathCasing";
import { canonicalStatePath } from "../utils/ProjectStatePaths";
import type {
  CtrlYokeGlobalSettings,
  PartialCtrlYokeSettings,
} from "../types/CtrlYokeSettings";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../types/CtrlYokeSettings";
import settingsSchema from "../../schemas/settings-schema.json";
import workflowSchema from "../../schemas/workflow-schema.json";
import {
  SETTING_SCOPES,
  SETTING_PATHS,
  TRUST_DECISIONS,
  type SettingScope,
  type SettingWriteScope,
} from "../types/DashboardConstants";
import {
  collectWorkspaceSensitiveSettingRequests,
  removeUntrustedWorkspaceSensitiveSettings,
  workspaceSensitiveSettingRequestKey,
  type WorkspaceSensitiveSettingRequest,
} from "./WorkspaceSensitiveSettings";
import {
  WorkspaceSettingsTrustStore,
  workspaceSettingsTrustStore,
  type WorkspaceSettingTrustDecision,
  type WorkspaceSettingsTrustDecisions,
} from "./WorkspaceSettingsTrustStore";

export type SettingSource = "cli" | SettingScope;

export interface ResolvedSetting<T> {
  value: T;
  source: SettingSource;
}

export interface ConfigBackend {
  getAll(): PartialCtrlYokeSettings;
  /** Write a setting and return the backend content read before applying it. */
  set<T>(path: string, value: T): Promise<PartialCtrlYokeSettings>;
  /** Backing file path used in diagnostics when available. */
  readonly filePath?: string;
  readonly isReadOnly?: boolean;
  /**
   * Root of the workspace a workspace-scope backend belongs to. It is the
   * identity the user's decisions about this workspace's sensitive settings
   * are recorded under; without it, every sensitive workspace value is
   * withheld.
   */
  readonly workspaceRoot?: string;
}

/** A sensitive workspace value together with the user's recorded decision. */
export interface WorkspaceSensitiveSettingState {
  request: WorkspaceSensitiveSettingRequest;
  decision: WorkspaceSettingTrustDecision | undefined;
}

const WORKSPACE_FORBIDDEN_SETTING_ROOTS = [
  SETTING_PATHS.WORKTREES,
  SETTING_PATHS.STORAGE,
  SETTING_PATHS.STATUS_LINE,
  SETTING_PATHS.USAGE_TRACKING_ENABLED,
  SETTING_PATHS.LANGUAGE_SERVERS_IDLE_SHUTDOWN_MINUTES,
  SETTING_PATHS.LANGUAGE_SERVERS_MAX_RUNNING,
  SETTING_PATHS.LANGUAGE_SERVERS_START_ON_LAUNCH,
] as const;

function getWorkspaceForbiddenSettingRoot(
  settingPath: string
): (typeof WORKSPACE_FORBIDDEN_SETTING_ROOTS)[number] | undefined {
  return WORKSPACE_FORBIDDEN_SETTING_ROOTS.find(
    (root) => settingPath === root || settingPath.startsWith(`${root}.`)
  );
}

function hasSettingPath(settings: unknown, settingPath: string): boolean {
  let current: unknown = settings;
  for (const part of settingPath.split(".")) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.prototype.hasOwnProperty.call(current, part)
    ) {
      return false;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return true;
}

type JsonSchema = {
  [key: string]: unknown;
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
};

const SCHEMA_DOCUMENTS: Record<string, JsonSchema> = {
  "settings.json": settingsSchema as JsonSchema,
  "workflow.json": workflowSchema as JsonSchema,
};

function resolveSchemaRef(schema: JsonSchema): JsonSchema {
  if (!schema.$ref) return schema;
  const [document = "settings.json", pointer = ""] = schema.$ref.split("#");
  const root = SCHEMA_DOCUMENTS[document.split("/").pop() ?? document];
  if (!root || !pointer) return schema;
  return (
    pointer
      .split("/")
      .filter(Boolean)
      .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
      .reduce<JsonSchema | undefined>((current, part) => {
        const referenced = current?.[part];
        return referenced && typeof referenced === "object"
          ? (referenced as JsonSchema)
          : undefined;
      }, root) ?? schema
  );
}

function schemaAllowsNull(
  schema: JsonSchema,
  seen = new Set<JsonSchema>()
): boolean {
  if (seen.has(schema)) return false;
  seen.add(schema);
  if (
    schema.type === "null" ||
    (Array.isArray(schema.type) && schema.type.includes("null"))
  ) {
    return true;
  }
  if (schema.$ref) return schemaAllowsNull(resolveSchemaRef(schema), seen);
  return [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])].some((branch) =>
    schemaAllowsNull(branch, seen)
  );
}

/**
 * Derive nullable setting leaves from the same schemas used to validate files,
 * so merge exceptions cannot drift from settings-schema.json.
 */
function getSettingSchema(settingPath: string): JsonSchema | undefined {
  let current: JsonSchema | undefined = SCHEMA_DOCUMENTS["settings.json"];
  for (const part of settingPath.split(".")) {
    if (!current) return undefined;
    current = resolveSchemaRef(current).properties?.[part];
  }
  return current;
}

function cloneSettingsValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneSettingsValue(item)) as T;
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        cloneSettingsValue(item),
      ])
    ) as T;
  }
  return value;
}

function getSettingDefault(settingPath: string): unknown {
  return settingPath.split(".").reduce<unknown>((current, part) => {
    if (!isPlainObject(current)) return undefined;
    return current[part];
  }, CTRLYOKE_SETTINGS_DEFAULTS);
}

/** Remove forbidden and malformed workspace sections without mutating data. */
function filterWorkspaceSettings(
  settings: Record<string, unknown>,
  prefix = "",
  defaults: unknown = CTRLYOKE_SETTINGS_DEFAULTS
): Record<string, unknown> {
  const filtered: Record<string, unknown> = {};
  const entries = Object.entries(settings);

  for (const [key, value] of entries) {
    const settingPath = prefix ? `${prefix}.${key}` : key;
    if (getWorkspaceForbiddenSettingRoot(settingPath)) {
      continue;
    }

    const defaultValue = isPlainObject(defaults) ? defaults[key] : undefined;
    if (
      isPlainObject(defaultValue) &&
      !isPlainObject(value) &&
      !(value === null && schemaAllowsNull(getSettingSchema(settingPath) ?? {}))
    ) {
      continue;
    }

    if (isPlainObject(value)) {
      const nested = filterWorkspaceSettings(
        value as Record<string, unknown>,
        settingPath,
        defaultValue
      );
      if (Object.keys(nested).length > 0) {
        filtered[key] = nested;
      }
      continue;
    }

    filtered[key] = value;
  }

  return filtered;
}

/** Recursively merge compatible objects, keeping defaults for malformed sections. */
function deepMerge<T extends Record<string, unknown>>(
  target: T,
  source: Partial<T>,
  prefix = ""
): T {
  const result = { ...target };
  for (const key of Object.keys(source) as (keyof T)[]) {
    const sourceVal = source[key];
    const targetVal = result[key];
    const settingPath = prefix ? `${prefix}.${String(key)}` : String(key);
    const settingDefault = getSettingDefault(settingPath);
    // modelPricing has freeform harness and model keys, so the schema's
    // object defaults cannot describe its nested merge boundaries. Merge its
    // harness tables per model; a workspace model object still replaces the
    // corresponding user model object as one rate entry.
    const isModelPricingHarness =
      settingPath.startsWith(`${SETTING_PATHS.MODEL_PRICING}.`) &&
      settingPath.split(".").length === 2;
    const isObjectSection =
      isPlainObject(settingDefault) || isModelPricingHarness;
    if (
      isObjectSection &&
      !isPlainObject(sourceVal) &&
      !(
        sourceVal === null &&
        schemaAllowsNull(getSettingSchema(settingPath) ?? {})
      )
    ) {
      continue;
    }
    if (
      isObjectSection &&
      isPlainObject(sourceVal) &&
      isPlainObject(targetVal)
    ) {
      result[key] = deepMerge(
        targetVal as Record<string, unknown>,
        sourceVal as Record<string, unknown>,
        settingPath
      ) as T[keyof T];
    } else if (
      isPlainObject(sourceVal) &&
      targetVal === null &&
      schemaAllowsNull(getSettingSchema(settingPath) ?? {}) &&
      isObjectSection
    ) {
      result[key] = deepMerge(
        settingDefault as Record<string, unknown>,
        sourceVal,
        settingPath
      ) as T[keyof T];
    } else if (sourceVal !== undefined) {
      result[key] = sourceVal as T[keyof T];
    }
  }
  return result;
}

/**
 * `spelling.words` is the one array setting whose scopes add up instead of
 * replacing each other: a team commits project terms to the workspace file
 * while each user keeps a personal list. The user value (or the default when
 * the user never set one) is the base, so removing a default word from the
 * user list sticks.
 */
function withUnionedSpellingWords(
  merged: CtrlYokeGlobalSettings,
  userLayerWords: readonly string[],
  workspaceWords: readonly (string | undefined)[] | undefined
): CtrlYokeGlobalSettings {
  if (!Array.isArray(workspaceWords) || !Array.isArray(userLayerWords)) {
    return merged;
  }
  const words = [
    ...new Set(
      [...userLayerWords, ...workspaceWords].filter(
        (word): word is string => typeof word === "string"
      )
    ),
  ];
  return { ...merged, spelling: { ...merged.spelling, words } };
}

/** Copy of `obj` without the value at `pathParts`, pruning parents it empties. */
function withoutPath(
  obj: Record<string, unknown>,
  pathParts: readonly string[]
): Record<string, unknown> {
  const [head, ...rest] = pathParts;
  if (head === undefined || !(head in obj)) return obj;
  const { [head]: child, ...others } = obj;
  if (rest.length === 0 || !isPlainObject(child)) return others;
  const pruned = withoutPath(child, rest);
  return Object.keys(pruned).length > 0
    ? { ...others, [head]: pruned }
    : others;
}

export class CtrlYokeConfigService {
  private workspaceBackend?: ConfigBackend;
  private userBackend?: ConfigBackend;
  private cliOverlay?: PartialCtrlYokeSettings;
  private cliOverlaySeedPaths = new Set<string>();
  private listeners: Set<() => void> = new Set();
  private warnedWorkspaceForbiddenPaths = new WeakMap<
    ConfigBackend,
    Set<string>
  >();
  private workspaceSettingsTrust: WorkspaceSettingsTrustDecisions =
    workspaceSettingsTrustStore;
  private sensitiveRequestsMemo?: {
    workspace: PartialCtrlYokeSettings;
    user: PartialCtrlYokeSettings | undefined;
    requests: WorkspaceSensitiveSettingRequest[];
  };
  private workspaceIdentityMemo?: { root: string; identity: string };
  private sharedLayerMemo?: {
    user: ConfigBackend | undefined;
    workspace: ConfigBackend | undefined;
    shared: boolean;
  };
  private mergedSettingsCache?: {
    settings: CtrlYokeGlobalSettings;
    userSettings: PartialCtrlYokeSettings | undefined;
    workspaceSettings: PartialCtrlYokeSettings | undefined;
    cliOverlay: PartialCtrlYokeSettings | undefined;
    trustRevision: object | undefined;
  };

  private invalidateMergedSettings(): void {
    this.mergedSettingsCache = undefined;
  }

  setWorkspaceBackend(backend: ConfigBackend): void {
    this.workspaceBackend = backend;
    this.sensitiveRequestsMemo = undefined;
    this.invalidateMergedSettings();
  }

  setUserBackend(backend: ConfigBackend): void {
    this.userBackend = backend;
    this.sensitiveRequestsMemo = undefined;
    this.invalidateMergedSettings();
  }

  /**
   * @param seedPaths Overlay paths that only choose a starting value. The
   * first `set()` of one of them (a write or a reset) drops it from the
   * overlay, so the user's choice takes effect for the rest of the process.
   */
  setCliOverlay(
    overlay: PartialCtrlYokeSettings,
    seedPaths: readonly string[] = []
  ): void {
    this.cliOverlay = overlay;
    this.cliOverlaySeedPaths = new Set(seedPaths);
    this.invalidateMergedSettings();
  }

  /** Replace the trust-decision source (tests only; defaults to the user store). */
  setWorkspaceSettingsTrust(trust: WorkspaceSettingsTrustDecisions): void {
    this.workspaceSettingsTrust = trust;
    this.sensitiveRequestsMemo = undefined;
    this.invalidateMergedSettings();
  }

  /**
   * Canonical identity of the active workspace for trust decisions, or
   * `undefined` when no workspace backend (or no workspace root) is set.
   */
  getWorkspaceTrustIdentity(): string | undefined {
    const root = this.workspaceBackend?.workspaceRoot;
    if (!root) return undefined;
    if (this.workspaceIdentityMemo?.root !== root) {
      this.workspaceIdentityMemo = {
        root,
        identity: WorkspaceSettingsTrustStore.canonicalizeWorkspace(root),
      };
    }
    return this.workspaceIdentityMemo.identity;
  }

  /**
   * Every sensitive value the workspace settings file requests (see
   * `WorkspaceSensitiveSettings.ts`) with the user's recorded decision;
   * `undefined` means not yet decided. Values identical to the user's own
   * setting are not listed — they never need approval.
   */
  getWorkspaceSensitiveSettingStates(): WorkspaceSensitiveSettingState[] {
    const identity = this.getWorkspaceTrustIdentity();
    return this.getWorkspaceSensitiveSettingRequests().map((request) => ({
      request,
      decision: identity
        ? this.workspaceSettingsTrust.getDecision(identity, request)
        : undefined,
    }));
  }

  /**
   * True when the workspace settings file is the user settings file, which
   * happens when ctrlyoke runs in the home directory. There is then no
   * separate workspace layer: workspace reads are empty, every source is
   * "user", and a workspace-scope write is applied at user scope. Treating
   * the one file as two layers would label every user value "workspace", and
   * resetting one of them there would delete the user's value.
   */
  isWorkspaceLayerSharedWithUser(): boolean {
    const user = this.userBackend;
    const workspace = this.workspaceBackend;
    const memo = this.sharedLayerMemo;
    if (memo && memo.user === user && memo.workspace === workspace) {
      return memo.shared;
    }
    const shared =
      user?.filePath !== undefined &&
      workspace?.filePath !== undefined &&
      pathsEqual(
        canonicalStatePath(user.filePath),
        canonicalStatePath(workspace.filePath)
      );
    this.sharedLayerMemo = { user, workspace, shared };
    return shared;
  }

  /** Absolute path of the active user-scope settings.json backend, when configured. */
  getUserFilePath(): string | undefined {
    return this.userBackend?.filePath;
  }

  /** Absolute path of the active workspace-scope settings.json backend, when configured. */
  getWorkspaceFilePath(): string | undefined {
    return this.workspaceBackend?.filePath;
  }

  /** Whether either persisted settings scope belongs to a newer ctrlyoke. */
  isSettingsReadOnly(): boolean {
    return Boolean(
      this.userBackend?.isReadOnly || this.workspaceBackend?.isReadOnly
    );
  }

  /** Get a top-level setting with source tracking */
  resolve<K extends keyof CtrlYokeGlobalSettings>(
    key: K
  ): ResolvedSetting<CtrlYokeGlobalSettings[K]> {
    if (this.cliOverlay && key in this.cliOverlay) {
      return { value: this.getAll()[key], source: "cli" };
    }
    if (key in this.getWorkspaceSettings()) {
      return { value: this.getAll()[key], source: "workspace" };
    }
    if (this.userBackend && key in this.userBackend.getAll()) {
      return { value: this.getAll()[key], source: "user" };
    }
    return { value: this.getAll()[key], source: "default" };
  }

  /** Get a top-level setting value (no source info) */
  get<K extends keyof CtrlYokeGlobalSettings>(
    key: K
  ): CtrlYokeGlobalSettings[K] {
    return this.getAll()[key];
  }

  /** Return the configured user-scope worktree root, if one is set. */
  getConfiguredWorktreeRoot(): string | undefined {
    const root = this.get("worktrees").root.trim();
    return root || undefined;
  }

  /**
   * Get a top-level setting from exactly one backend, with no cross-scope
   * merge — `undefined` when that backend doesn't define the key at all.
   * Use this (instead of `get`/`getAll`) when a caller needs to reason about
   * user-scope and workspace-scope values separately, e.g. to union array
   * settings explicitly rather than letting the normal deep-merge replace one
   * scope's array with another's.
   */
  getScoped<K extends keyof CtrlYokeGlobalSettings>(
    key: K,
    scope: SettingWriteScope
  ): PartialCtrlYokeSettings[K] | undefined {
    const backend =
      scope === SETTING_SCOPES.WORKSPACE
        ? this.workspaceBackend
        : this.userBackend;
    if (scope === SETTING_SCOPES.WORKSPACE) {
      return this.getWorkspaceSettings()[key];
    }
    return backend?.getAll()[key];
  }

  /**
   * One scope's own raw settings: no merge with the other layer or with the
   * defaults, so a key absent here means that layer inherits it. The workspace
   * layer is the trust-filtered view that `getLeafSources()` uses, so an
   * unapproved sensitive value is never shown as if it applied. When the
   * workspace file is the user file there is no workspace layer and this
   * returns `{}` for it (see `isWorkspaceLayerSharedWithUser()`). The result is
   * a deep copy; mutating it does not affect the service.
   */
  getLayer(scope: SettingWriteScope): PartialCtrlYokeSettings {
    if (scope === SETTING_SCOPES.WORKSPACE) {
      return cloneSettingsValue(this.getWorkspaceSettings());
    }
    return cloneSettingsValue(this.userBackend?.getAll() ?? {});
  }

  /** Get a nested setting value using dot notation (e.g. "execution.reuseRunningTerminal") */
  getNested(path: string): unknown {
    const parts = path.split(".");
    let current: unknown = this.getAll();
    for (const part of parts) {
      if (
        current === null ||
        current === undefined ||
        typeof current !== "object"
      ) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[part];
    }
    return current;
  }

  /** Get all settings merged from all backends */
  getAll(): CtrlYokeGlobalSettings {
    // FileConfigBackend.getAll() retains its per-read stat check so external
    // edits remain visible even if a file watcher event is missed. Comparing
    // the returned object identities keeps the merged tree cached while still
    // detecting those edits without repeating the deep merges.
    const userSettings = this.userBackend?.getAll();
    const workspaceSettings = this.workspaceBackend?.getAll();
    const hasSensitiveRequests =
      this.getWorkspaceSensitiveSettingRequests().length > 0;
    const trustRevision = hasSensitiveRequests
      ? this.workspaceSettingsTrust.revision
      : undefined;
    const cached = this.mergedSettingsCache;
    if (
      cached &&
      cached.userSettings === userSettings &&
      cached.workspaceSettings === workspaceSettings &&
      cached.cliOverlay === this.cliOverlay &&
      cached.trustRevision === trustRevision
    ) {
      return cloneSettingsValue(cached.settings);
    }

    let result: CtrlYokeGlobalSettings = {
      ...CTRLYOKE_SETTINGS_DEFAULTS,
    } as CtrlYokeGlobalSettings;

    if (userSettings) {
      result = deepMerge(
        result as unknown as Record<string, unknown>,
        userSettings as unknown as Record<string, unknown>
      ) as unknown as CtrlYokeGlobalSettings;
    }

    if (this.workspaceBackend) {
      const userLayerSpellingWords = result.spelling.words;
      const scopedWorkspaceSettings = this.getWorkspaceSettings();
      result = deepMerge(
        result as unknown as Record<string, unknown>,
        scopedWorkspaceSettings as unknown as Record<string, unknown>
      ) as unknown as CtrlYokeGlobalSettings;
      result = withUnionedSpellingWords(
        result,
        userLayerSpellingWords,
        scopedWorkspaceSettings.spelling?.words
      );
    }

    if (this.cliOverlay) {
      result = deepMerge(
        result as unknown as Record<string, unknown>,
        this.cliOverlay as unknown as Record<string, unknown>
      ) as unknown as CtrlYokeGlobalSettings;
    }

    this.mergedSettingsCache = {
      settings: result,
      userSettings,
      workspaceSettings,
      cliOverlay: this.cliOverlay,
      trustRevision,
    };
    return cloneSettingsValue(result);
  }

  /** Set a setting at workspace or user scope using dot notation path */
  async set(
    path: string,
    value: unknown,
    requestedScope: SettingWriteScope
  ): Promise<void> {
    // One file, one layer: see isWorkspaceLayerSharedWithUser().
    const scope =
      requestedScope === SETTING_SCOPES.WORKSPACE &&
      this.isWorkspaceLayerSharedWithUser()
        ? SETTING_SCOPES.USER
        : requestedScope;
    const forbiddenRoot =
      scope === SETTING_SCOPES.WORKSPACE
        ? getWorkspaceForbiddenSettingRoot(path)
        : undefined;
    if (forbiddenRoot === SETTING_PATHS.WORKTREES) {
      throw new Error(
        "The worktrees.root setting is user-scope only and cannot be written at workspace scope."
      );
    }
    if (forbiddenRoot === SETTING_PATHS.STORAGE) {
      throw new Error(
        "The storage.runHistoryLocation setting is user-scope only and cannot be written at workspace scope."
      );
    }
    if (
      forbiddenRoot === SETTING_PATHS.STATUS_LINE ||
      forbiddenRoot === SETTING_PATHS.USAGE_TRACKING_ENABLED ||
      forbiddenRoot === SETTING_PATHS.LANGUAGE_SERVERS_IDLE_SHUTDOWN_MINUTES ||
      forbiddenRoot === SETTING_PATHS.LANGUAGE_SERVERS_MAX_RUNNING ||
      forbiddenRoot === SETTING_PATHS.LANGUAGE_SERVERS_START_ON_LAUNCH
    ) {
      throw new Error(
        `The ${path} setting is machine-scoped and cannot be written at workspace scope.`
      );
    }
    const backend =
      scope === SETTING_SCOPES.WORKSPACE
        ? this.workspaceBackend
        : this.userBackend;
    if (!backend) {
      throw new Error(`No ${scope} backend configured`);
    }
    const before = await backend.set(path, value);
    if (scope === SETTING_SCOPES.WORKSPACE) {
      const sensitiveBefore =
        this.getWorkspaceSensitiveSettingRequestsFrom(before);
      await this.approveNewWorkspaceSensitiveValues(sensitiveBefore, path);
    }
    this.releaseCliOverlaySeed(path);
    this.notify();
  }

  private releaseCliOverlaySeed(path: string): void {
    if (!this.cliOverlay || !this.cliOverlaySeedPaths.delete(path)) return;
    this.cliOverlay = withoutPath(
      this.cliOverlay as Record<string, unknown>,
      path.split(".")
    ) as PartialCtrlYokeSettings;
  }

  /**
   * A sensitive value the user just wrote at workspace scope through ctrlyoke
   * itself is their own choice, so record it as allowed. Only values that
   * were not already requested are approved: an unapproved value committed
   * to the file by someone else stays pending even if this write touched the
   * same setting. A write inside a whole-value setting (the dashboard edits
   * `defaults.toolPermissions.mode`, not the whole object) approves the new
   * whole value only when the value it replaced was already allowed or absent.
   */
  private async approveNewWorkspaceSensitiveValues(
    before: readonly WorkspaceSensitiveSettingRequest[],
    writtenPath: string
  ): Promise<void> {
    const identity = this.getWorkspaceTrustIdentity();
    if (!identity) return;
    const previousKeys = new Set(
      before.map((request) => workspaceSensitiveSettingRequestKey(request))
    );
    const added = this.getWorkspaceSensitiveSettingRequests().filter(
      (request) => {
        const writeIsInsideWholeValue = writtenPath.startsWith(
          `${request.settingPath}.`
        );
        return (
          !previousKeys.has(workspaceSensitiveSettingRequestKey(request)) &&
          (request.settingPath === writtenPath ||
            request.settingPath.startsWith(`${writtenPath}.`) ||
            (writeIsInsideWholeValue &&
              !before.some(
                (previous) =>
                  previous.settingPath === request.settingPath &&
                  this.workspaceSettingsTrust.getDecision(
                    identity,
                    previous
                  ) !== TRUST_DECISIONS.ALLOW
              )))
        );
      }
    );
    await this.workspaceSettingsTrust.setDecisions(
      identity,
      added,
      TRUST_DECISIONS.ALLOW
    );
  }

  /** Subscribe to config changes */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Build a dot-notation leaf path → source map by walking workspace and user backends.
   * workspace wins over user when both have the same leaf path.
   */
  getLeafSources(): Record<string, SettingSource> {
    const sources: Record<string, SettingSource> = {};

    function walkLeaves(
      obj: unknown,
      prefix: string,
      source: SettingSource
    ): void {
      if (
        obj === null ||
        obj === undefined ||
        typeof obj !== "object" ||
        Array.isArray(obj)
      ) {
        if (prefix) sources[prefix] = source;
        return;
      }

      // Record the object path itself so aggregate editors (for example
      // workflow.defaultEndCondition) can still show source and reset state.
      if (prefix) {
        sources[prefix] = source;
      }

      for (const [key, value] of Object.entries(
        obj as Record<string, unknown>
      )) {
        walkLeaves(value, prefix ? `${prefix}.${key}` : key, source);
      }
    }

    if (this.userBackend) walkLeaves(this.userBackend.getAll(), "", "user");
    if (this.workspaceBackend)
      walkLeaves(this.getWorkspaceSettings(), "", "workspace");

    return sources;
  }

  /** Notify all subscribers */
  notify(): void {
    this.invalidateMergedSettings();
    this.listeners.forEach((listener) => listener());
  }

  /**
   * Sensitive values requested by the workspace file, memoized on the
   * backends' cached objects (both return the same object until written).
   */
  private getWorkspaceSensitiveSettingRequests(): WorkspaceSensitiveSettingRequest[] {
    if (!this.workspaceBackend || this.isWorkspaceLayerSharedWithUser()) {
      return [];
    }
    const workspace = this.workspaceBackend.getAll();
    const user = this.userBackend?.getAll();
    const memo = this.sensitiveRequestsMemo;
    if (memo?.workspace === workspace && memo.user === user) {
      return memo.requests;
    }
    const requests = this.getWorkspaceSensitiveSettingRequestsFrom(workspace);
    this.sensitiveRequestsMemo = { workspace, user, requests };
    return requests;
  }

  private getWorkspaceSensitiveSettingRequestsFrom(
    settings: PartialCtrlYokeSettings
  ): WorkspaceSensitiveSettingRequest[] {
    return collectWorkspaceSensitiveSettingRequests(
      filterWorkspaceSettings(
        settings as Record<string, unknown>
      ) as PartialCtrlYokeSettings,
      this.userBackend?.getAll() ?? {}
    );
  }

  /**
   * Workspace settings with forbidden paths removed and every sensitive value
   * the user has not allowed withheld, so the user/default value applies.
   * Undecided values are reported to the trust store so a host can ask.
   */
  private getWorkspaceSettings(): PartialCtrlYokeSettings {
    const settings = this.getForbiddenFilteredWorkspaceSettings();
    const requests = this.getWorkspaceSensitiveSettingRequests();
    if (requests.length === 0) {
      return settings;
    }

    const identity = this.getWorkspaceTrustIdentity();
    const allowedKeys = new Set<string>();
    const undecided: WorkspaceSensitiveSettingRequest[] = [];
    for (const request of requests) {
      const decision = identity
        ? this.workspaceSettingsTrust.getDecision(identity, request)
        : undefined;
      if (decision === TRUST_DECISIONS.ALLOW) {
        allowedKeys.add(workspaceSensitiveSettingRequestKey(request));
      } else if (decision === undefined) {
        undecided.push(request);
      }
    }
    if (identity && undecided.length > 0) {
      this.workspaceSettingsTrust.reportUndecided(identity, undecided);
    }
    if (allowedKeys.size === requests.length) {
      return settings;
    }
    return removeUntrustedWorkspaceSensitiveSettings(
      settings,
      this.userBackend?.getAll() ?? {},
      (request) => allowedKeys.has(workspaceSensitiveSettingRequestKey(request))
    );
  }

  /** Return workspace settings after removing forbidden user/machine paths. */
  private getForbiddenFilteredWorkspaceSettings(): PartialCtrlYokeSettings {
    if (!this.workspaceBackend || this.isWorkspaceLayerSharedWithUser()) {
      return {};
    }

    const settings = this.workspaceBackend.getAll();
    for (const forbiddenPath of WORKSPACE_FORBIDDEN_SETTING_ROOTS) {
      if (!hasSettingPath(settings, forbiddenPath)) {
        continue;
      }

      let warnedPaths = this.warnedWorkspaceForbiddenPaths.get(
        this.workspaceBackend
      );
      if (!warnedPaths) {
        warnedPaths = new Set<string>();
        this.warnedWorkspaceForbiddenPaths.set(
          this.workspaceBackend,
          warnedPaths
        );
      }
      if (warnedPaths.has(forbiddenPath)) {
        continue;
      }
      warnedPaths.add(forbiddenPath);

      const scopeDescription =
        forbiddenPath === SETTING_PATHS.STORAGE ||
        forbiddenPath === SETTING_PATHS.WORKTREES
          ? "user-only"
          : "machine-scoped";
      console.warn(
        `[ctrlyoke] Ignoring ${scopeDescription} ${forbiddenPath} settings in workspace file ${this.workspaceBackend.filePath ?? "<workspace settings file>"}.`
      );
    }

    return filterWorkspaceSettings(
      settings as unknown as Record<string, unknown>
    ) as PartialCtrlYokeSettings;
  }
}

export const configService = new CtrlYokeConfigService();
