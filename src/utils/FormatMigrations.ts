/**
 * In-memory format migrations for persisted ctrlyoke documents.
 *
 * Keep this module Node-only and vscode-free: the extension, CLI, MCP server,
 * and detached statusline launcher all load it.
 */
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
  readSchemaVersion,
  type PersistedStore,
} from "./PersistedSchemaGuard";

export { CURRENT_SCHEMA_VERSIONS, PERSISTED_STORES };

export interface FormatMigration {
  store: PersistedStore;
  from: number;
  /** One line shown by migration tooling and in backup logs. */
  describe: string;
  /** Pure transformation of untyped persisted JSON. */
  migrate(doc: unknown): unknown;
}

/** Baselines for the first release format. Keep aligned with the release build. */
export const BASELINE_SCHEMA_VERSIONS: Record<PersistedStore, number> = {
  [PERSISTED_STORES.WORKFLOW_DEFINITION]: 1,
  [PERSISTED_STORES.SETTINGS]: 1,
  [PERSISTED_STORES.RUN_FILE]: 1,
  [PERSISTED_STORES.CHILD_RUN_STATE]: 1,
  [PERSISTED_STORES.LINEAGE_DESCRIPTOR]: 1,
  [PERSISTED_STORES.RUNNER_LOCK]: 2,
  [PERSISTED_STORES.TIMELINE]: 1,
  [PERSISTED_STORES.PROJECT_METADATA]: 1,
  [PERSISTED_STORES.EXTERNAL_ROOTS_TRUST]: 1,
  [PERSISTED_STORES.SECRET_GRANTS_TRUST]: 1,
  [PERSISTED_STORES.WORKSPACE_SETTINGS_TRUST]: 1,
  [PERSISTED_STORES.COORDINATION_BOARD]: 1,
  [PERSISTED_STORES.LIFETIME_USAGE]: 1,
  [PERSISTED_STORES.OBSERVED_USAGE]: 1,
  [PERSISTED_STORES.PROVIDER_USAGE]: 1,
  [PERSISTED_STORES.MANAGED_WORKTREE_RECORD]: 1,
  [PERSISTED_STORES.NAMED_WORKTREE_SETUP]: 1,
  [PERSISTED_STORES.INSTALLATIONS]: 1,
  [PERSISTED_STORES.HISTORY_TRASH_ENTRY]: 1,
  [PERSISTED_STORES.SESSION_ATTACHMENTS]: 1,
  [PERSISTED_STORES.SKILL_ORIGIN]: 1,
  [PERSISTED_STORES.RUN_DEFINITION_ANCHOR]: 1,
  [PERSISTED_STORES.RUN_DEFINITION_BASELINE]: 1,
  [PERSISTED_STORES.LIVE_USAGE]: 1,
  [PERSISTED_STORES.OUTPUT_BOOKMARKS]: 1,
  [PERSISTED_STORES.REMOTE_ACCESS_TRIAL]: 1,
  [PERSISTED_STORES.UPDATE_CHECK]: 1,
};

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Settings v2: Codex's sandbox strictness became the cross-harness
 * `defaults.sandboxMode` (`workspace-write` | `read-only`), and the approval
 * policy now follows the permission mode alone. `danger-full-access` maps to
 * `workspace-write`: "no sandbox" is now `sandbox: false`, the shipped default.
 */
/**
 * Settings v3: `defaults.endCondition`/`preCondition` may be a
 * `{ use: <preset> }` reference. No v2 value changes, so only the version
 * stamp moves.
 */
function migrateSettingsV2ToV3(doc: unknown): unknown {
  if (!isJsonObject(doc) || typeof doc.schemaVersion !== "number") return doc;
  return { ...doc, schemaVersion: 3 };
}

function migrateSettingsV1ToV2(doc: unknown): unknown {
  if (!isJsonObject(doc)) return doc;
  const next: JsonObject = { ...doc };
  if (typeof next.schemaVersion === "number") next.schemaVersion = 2;
  if (!isJsonObject(next.permissions)) return next;
  const permissions: JsonObject = { ...next.permissions };
  const codexSandboxMode = permissions.codexSandboxMode;
  delete permissions.codexSandboxMode;
  delete permissions.codexApprovalPolicy;
  next.permissions = permissions;
  if (typeof codexSandboxMode !== "string") return next;
  const defaults: JsonObject = isJsonObject(next.defaults)
    ? { ...next.defaults }
    : {};
  if (defaults.sandboxMode === undefined) {
    defaults.sandboxMode =
      codexSandboxMode === "read-only" ? "read-only" : "workspace-write";
  }
  next.defaults = defaults;
  return next;
}

/** Add the intended use to each preset in a workflow and its inline children. */
function inferMissingConditionPresetUses(doc: unknown): unknown {
  function visit(value: unknown, definition: boolean): unknown {
    if (Array.isArray(value)) return value.map((item) => visit(item, false));
    if (!isJsonObject(value)) return value;
    const next: JsonObject = { ...value };
    if (definition && isJsonObject(value.conditions)) {
      next.conditions = Object.fromEntries(
        Object.entries(value.conditions).map(([name, preset]) => {
          if (!isJsonObject(preset)) return [name, preset];
          const actions = [preset.onPass, preset.onFail];
          const retry = actions.includes("retry");
          const skip = actions.includes("skipPrompt");
          const endOnly = [
            "maxRetries",
            "retryPrompt",
            "passRetryPrompt",
            "resumeSessionOnRetry",
          ].some((field) => field in preset);
          // skipPrompt makes it a pre-condition, retry or an end-only field an
          // end condition; a preset with both was never valid as either.
          if (skip && (retry || endOnly))
            throw new Error(
              `Condition preset '${name}' uses skipPrompt together with retry or an end-condition-only field`
            );
          const usedAs =
            retry || endOnly
              ? "endCondition"
              : skip
                ? "preCondition"
                : preset.onFail !== undefined
                  ? "any"
                  : "endCondition";
          // A file without `schemaVersion` counts as format 1 even when it was
          // written for format 2, so never overwrite a `usedAs` already there.
          return [name, { ...preset, usedAs: preset.usedAs ?? usedAs }];
        })
      );
    }
    for (const key of ["steps", "parallel", "finalStep"]) {
      if (key in value) next[key] = visit(value[key], false);
    }
    if (isJsonObject(value.workflow))
      next.workflow = visit(value.workflow, true);
    return next;
  }
  const result = visit(doc, true);
  return result;
}

function migrateWorkflowV1ToV2(doc: unknown): unknown {
  const result = inferMissingConditionPresetUses(doc);
  if (isJsonObject(result) && typeof result.schemaVersion === "number")
    result.schemaVersion = 2;
  return result;
}

/** Migrate authored workflow and optional run state, repairing missing preset uses. */
export function migrateWorkflowAndRunToCurrent(source: unknown): unknown {
  let migrated = migrateToCurrent(
    PERSISTED_STORES.WORKFLOW_DEFINITION,
    source
  ).doc;
  if (isJsonObject(migrated)) {
    // Format-2 files can also have been stamped by the old run-file reader
    // without receiving the workflow migration. Repair only absent values.
    migrated = inferMissingConditionPresetUses(migrated);
  }
  if (isJsonObject(migrated) && migrated._runtime) {
    migrated = migrateToCurrent(PERSISTED_STORES.RUN_FILE, migrated).doc;
  }
  return migrated;
}

/** Ordered migrations, one entry for every version transition. */
export const MIGRATIONS: Record<PersistedStore, readonly FormatMigration[]> = {
  [PERSISTED_STORES.WORKFLOW_DEFINITION]: [
    {
      store: PERSISTED_STORES.WORKFLOW_DEFINITION,
      from: 1,
      describe: "Infer condition preset uses",
      migrate: migrateWorkflowV1ToV2,
    },
  ],
  [PERSISTED_STORES.SETTINGS]: [
    {
      store: PERSISTED_STORES.SETTINGS,
      from: 1,
      describe:
        "Move permissions.codexSandboxMode to defaults.sandboxMode and remove permissions.codexApprovalPolicy",
      migrate: migrateSettingsV1ToV2,
    },
    {
      store: PERSISTED_STORES.SETTINGS,
      from: 2,
      // Additive for v2 files: every v2 value means the same in v3. The bump
      // stops an older host, which can't resolve a reference, from rewriting
      // a v3 file.
      describe:
        "Allow defaults.endCondition and defaults.preCondition to name a condition preset",
      migrate: migrateSettingsV2ToV3,
    },
  ],
  [PERSISTED_STORES.CHILD_RUN_STATE]: [],
  [PERSISTED_STORES.RUN_FILE]: [
    {
      store: PERSISTED_STORES.RUN_FILE,
      from: 1,
      describe: "Add per-run activity timestamps",
      migrate: (doc) => doc,
    },
    {
      store: PERSISTED_STORES.RUN_FILE,
      from: 2,
      describe: "Allow the noTurnStarted prompt terminal status",
      migrate: (doc) => doc,
    },
    {
      store: PERSISTED_STORES.RUN_FILE,
      from: 3,
      describe: "Record the named worktree directory and previous branch",
      migrate: (doc) => doc,
    },
    {
      store: PERSISTED_STORES.RUN_FILE,
      from: 4,
      // Stamp only: a v4 root has no `_runtime.settingsSnapshot`, and building
      // one reads child manifests and current settings, which a one-document
      // migration cannot do. `ensureRunSettingsSnapshot`
      // (RunSettingsSnapshotMigrator.ts) builds it beside the child resolver.
      describe: "Allow the root run's settings snapshot",
      migrate: (doc) => doc,
    },
  ],
  [PERSISTED_STORES.LINEAGE_DESCRIPTOR]: [],
  [PERSISTED_STORES.RUNNER_LOCK]: [],
  [PERSISTED_STORES.TIMELINE]: [
    {
      store: PERSISTED_STORES.TIMELINE,
      from: 1,
      describe: "Stamp timeline manifest format v2",
      migrate: (doc) => doc,
    },
    {
      store: PERSISTED_STORES.TIMELINE,
      from: 2,
      describe: "Allow noTurnStarted attempt terminal events",
      migrate: (doc) => doc,
    },
  ],
  [PERSISTED_STORES.PROJECT_METADATA]: [],
  [PERSISTED_STORES.EXTERNAL_ROOTS_TRUST]: [],
  [PERSISTED_STORES.SECRET_GRANTS_TRUST]: [],
  [PERSISTED_STORES.WORKSPACE_SETTINGS_TRUST]: [],
  [PERSISTED_STORES.COORDINATION_BOARD]: [],
  [PERSISTED_STORES.LIFETIME_USAGE]: [],
  [PERSISTED_STORES.OBSERVED_USAGE]: [],
  [PERSISTED_STORES.PROVIDER_USAGE]: [],
  [PERSISTED_STORES.MANAGED_WORKTREE_RECORD]: [],
  [PERSISTED_STORES.NAMED_WORKTREE_SETUP]: [],
  [PERSISTED_STORES.INSTALLATIONS]: [],
  [PERSISTED_STORES.HISTORY_TRASH_ENTRY]: [],
  [PERSISTED_STORES.SESSION_ATTACHMENTS]: [],
  [PERSISTED_STORES.SKILL_ORIGIN]: [],
  [PERSISTED_STORES.RUN_DEFINITION_ANCHOR]: [],
  [PERSISTED_STORES.RUN_DEFINITION_BASELINE]: [],
  [PERSISTED_STORES.LIVE_USAGE]: [],
  [PERSISTED_STORES.OUTPUT_BOOKMARKS]: [],
  [PERSISTED_STORES.REMOTE_ACCESS_TRIAL]: [],
  [PERSISTED_STORES.UPDATE_CHECK]: [],
};

export class MigrationError extends Error {
  constructor(
    readonly store: PersistedStore,
    readonly fromVersion: number,
    message: string,
    readonly migrationCause?: unknown
  ) {
    super(message);
    this.name = "MigrationError";
  }
}

function schemaVersionFor(
  store: PersistedStore,
  doc: unknown
): number | undefined {
  if (store === PERSISTED_STORES.RUN_FILE) {
    const runtime = (doc as { _runtime?: unknown } | null)?._runtime;
    return readSchemaVersion(runtime);
  }
  return readSchemaVersion(doc);
}

function validateMigrationChains(): void {
  for (const store of Object.values(PERSISTED_STORES)) {
    const chain = MIGRATIONS[store];
    let expectedFrom = BASELINE_SCHEMA_VERSIONS[store];
    for (const migration of chain) {
      if (migration.store !== store || migration.from !== expectedFrom) {
        throw new Error(`Invalid format migration chain for ${store}`);
      }
      expectedFrom++;
    }
    if (expectedFrom !== CURRENT_SCHEMA_VERSIONS[store]) {
      throw new Error(
        `Format migration chain for ${store} ends at ${expectedFrom}, but current format is ${CURRENT_SCHEMA_VERSIONS[store]}`
      );
    }
  }
}

validateMigrationChains();

/** Migrate a document in memory to this build's current persisted shape. */
export function migrateToCurrent(
  store: PersistedStore,
  doc: unknown
): { doc: unknown; fromVersion: number; applied: string[] } {
  const foundVersion = schemaVersionFor(store, doc);
  const fromVersion = foundVersion ?? BASELINE_SCHEMA_VERSIONS[store];
  if (fromVersion > CURRENT_SCHEMA_VERSIONS[store]) {
    return { doc, fromVersion, applied: [] };
  }
  if (fromVersion < BASELINE_SCHEMA_VERSIONS[store]) {
    throw new MigrationError(
      store,
      fromVersion,
      `No migration chain is available for ${store} format ${fromVersion}`
    );
  }

  let migrated = doc;
  const applied: string[] = [];
  for (const migration of MIGRATIONS[store]) {
    if (migration.from < fromVersion) continue;
    try {
      migrated = migration.migrate(migrated);
    } catch (error) {
      throw new MigrationError(
        store,
        migration.from,
        `Failed to migrate ${store} format ${migration.from}: ${migration.describe}: ${error instanceof Error ? error.message : String(error)}`,
        error
      );
    }
    applied.push(migration.describe);
  }
  return { doc: migrated, fromVersion, applied };
}
