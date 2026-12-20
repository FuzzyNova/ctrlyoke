import type { PromptFile, WorkingFileRuntime } from "../types/CtrlYokeTypes";
import {
  HARNESS_IDS,
  PROMPT_PROPERTIES,
  type HarnessId,
} from "../types/DashboardConstants";
import {
  RUN_SETTINGS_SNAPSHOT_FIELDS,
  type RunSettingsSnapshot,
  TOOL_PERMISSION_SNAPSHOT_FIELDS,
  type RunSettingsSnapshotField,
  type SettingsDefaultsSource,
  type ToolPermissionSnapshotField,
} from "../types/RunSettingsSnapshot";
import { workflowPropertiesOf } from "./SettingsDefaults";

/**
 * Building the settings snapshot of a run tree a v0.13.0 ctrlyoke started
 * (editable running sub-workflow settings plan, decision 6 and §6.1). Such a
 * tree's root has no `_runtime.settingsSnapshot`, but it already records
 * almost every value one needs: the root's settings-defaulted keys were filled
 * from the settings the run started with, and every started child's launch
 * record holds the defaults it ran with (`definitionInputs.settingsDefaults`).
 * Pure: the caller reads the files and supplies the current settings.
 */

const F = RUN_SETTINGS_SNAPSHOT_FIELDS;

const ALL_HARNESS_IDS: readonly HarnessId[] = Object.values(HARNESS_IDS);

/** What one started child's launch recorded of the settings it ran with. */
export interface RecordedChildSettings {
  /** The defaults its launch applied (`definitionInputs.settingsDefaults`). */
  readonly settingsDefaults: Readonly<Record<string, unknown>>;
  /**
   * Its own workflow-level values at launch, before any default (what
   * `populateSettingsDefaults` was computed against): they tell which harness
   * a defaulted model belongs to and which `toolPermissions` sub-fields
   * settings filled in.
   */
  readonly explicit: Readonly<Record<string, unknown>>;
  /** When it launched (its manifest's `startedAt`): the earliest wins a conflict. */
  readonly launchedAt: number;
}

/**
 * One level that recorded settings: the root, or a started child. `defaults`
 * holds only values settings supplied, `explicit` what the level set itself.
 */
interface RecordedLevel {
  readonly defaults: Readonly<Record<string, unknown>>;
  readonly explicit: Readonly<Record<string, unknown>>;
}

/** A recovered value, or `undefined` when the level did not record one. */
type Recovered<T> = { readonly value: T } | undefined;

function recordedValue(level: RecordedLevel, key: string): Recovered<unknown> {
  const value = level.defaults[key];
  return value === undefined || level.explicit[key] !== undefined
    ? undefined
    : { value: structuredClone(value) };
}

/** The harness a level's defaults were computed for. */
function effectiveHarnessOf(level: RecordedLevel): HarnessId | undefined {
  return (level.explicit.harness ?? level.defaults.harness) as
    HarnessId | undefined;
}

/**
 * A sub-field of `toolPermissions` that settings filled in. The recorded
 * default is the merged object (the level's own sub-fields with the settings'
 * ones), so a sub-field counts only when the level's own object lacks it; an
 * explicit `null` means none was seeded.
 */
function recordedToolPermission(
  level: RecordedLevel,
  subField: string
): Recovered<unknown> {
  const own = level.explicit[PROMPT_PROPERTIES.TOOL_PERMISSIONS] as
    Record<string, unknown> | null | undefined;
  if (own === null || own?.[subField] !== undefined) return undefined;
  const merged = level.defaults[PROMPT_PROPERTIES.TOOL_PERMISSIONS] as
    Record<string, unknown> | null | undefined;
  const value = merged?.[subField];
  return value === undefined ? undefined : { value: structuredClone(value) };
}

/** The first level, in priority order, that recorded a value. */
function firstRecorded<T>(
  levels: readonly RecordedLevel[],
  recover: (level: RecordedLevel) => Recovered<unknown>
): Recovered<T> {
  for (const level of levels) {
    const recovered = recover(level);
    if (recovered) return recovered as Recovered<T>;
  }
  return undefined;
}

type FieldRecovery<Field extends RunSettingsSnapshotField> = (
  levels: readonly RecordedLevel[],
  live: SettingsDefaultsSource
) => RunSettingsSnapshot[Field];

/** A field filled from the workflow key of the same value, else current settings. */
function fromKey<Field extends RunSettingsSnapshotField>(
  field: Field,
  key: string,
  toSetting: (value: unknown) => unknown = (value) => value
): FieldRecovery<Field> {
  return (levels, live) => {
    const recovered = firstRecorded<unknown>(levels, (level) =>
      recordedValue(level, key)
    );
    return recovered
      ? (toSetting(recovered.value) as RunSettingsSnapshot[Field])
      : live.read(field);
  };
}

/**
 * A per-harness field (model, additional arguments): each harness's value
 * comes from a level whose defaults were computed for that harness. A harness
 * no level used takes current settings.
 */
function perHarness<
  Field extends typeof F.MODEL_BY_HARNESS | typeof F.ADDITIONAL_ARGS_BY_HARNESS,
>(field: Field, key: string): FieldRecovery<Field> {
  return (levels, live) => {
    const values = { ...live.read(field) } as Record<HarnessId, string>;
    for (const harness of ALL_HARNESS_IDS) {
      const recovered = firstRecorded<string>(levels, (level) =>
        effectiveHarnessOf(level) === harness
          ? recordedValue(level, key)
          : undefined
      );
      if (recovered) values[harness] = recovered.value;
    }
    return values as RunSettingsSnapshot[Field];
  };
}

function toolPermission<Field extends ToolPermissionSnapshotField>(
  field: Field
): FieldRecovery<Field> {
  const subField = TOOL_PERMISSION_SNAPSHOT_FIELDS[field];
  return (levels, live) =>
    (firstRecorded<RunSettingsSnapshot[Field]>(levels, (level) =>
      recordedToolPermission(level, subField)
    )?.value ?? live.read(field)) as RunSettingsSnapshot[Field];
}

/**
 * A catalog the recorded values cannot give back: a workflow records the
 * seeded catalog (built-in presets plus the library's default-named ones,
 * merged with its own), from which neither the library nor the list of
 * default names can be separated. Current settings fill it, which is what a
 * sub-workflow launched now would read anyway.
 */
function currentSettings<Field extends RunSettingsSnapshotField>(
  field: Field
): FieldRecovery<Field> {
  return (_levels, live) => live.read(field);
}

/**
 * How each snapshot field is recovered. The mapped type requires an entry for
 * every field of {@link RunSettingsSnapshot}, so a field added there cannot be
 * forgotten here.
 */
const RECOVERY: {
  readonly [Field in RunSettingsSnapshotField]: FieldRecovery<Field>;
} = {
  [F.DEFAULT_HARNESS]: fromKey(F.DEFAULT_HARNESS, PROMPT_PROPERTIES.HARNESS),
  [F.MODEL_BY_HARNESS]: perHarness(F.MODEL_BY_HARNESS, PROMPT_PROPERTIES.MODEL),
  [F.ADDITIONAL_ARGS_BY_HARNESS]: perHarness(
    F.ADDITIONAL_ARGS_BY_HARNESS,
    PROMPT_PROPERTIES.ADDITIONAL_ARGS
  ),
  [F.EXECUTION_MODE]: fromKey(
    F.EXECUTION_MODE,
    PROMPT_PROPERTIES.EXECUTION_MODE
  ),
  // The default is `normalizeAgentSelection(setting)`: `null` was `""`.
  [F.DEFAULT_AGENT]: fromKey(
    F.DEFAULT_AGENT,
    PROMPT_PROPERTIES.AGENT,
    (value) => (value === null ? "" : value)
  ),
  [F.DEFAULT_SKILLS]: fromKey(F.DEFAULT_SKILLS, PROMPT_PROPERTIES.SKILLS),
  [F.RESUME_SESSION]: fromKey(
    F.RESUME_SESSION,
    PROMPT_PROPERTIES.RESUME_SESSION
  ),
  [F.MCP_SERVERS]: fromKey(F.MCP_SERVERS, PROMPT_PROPERTIES.MCP_SERVERS),
  [F.HOOKS]: fromKey(F.HOOKS, PROMPT_PROPERTIES.HOOKS),
  [F.CONDITION_PRESETS]: currentSettings(F.CONDITION_PRESETS),
  [F.DEFAULT_CONDITION_PRESETS]: currentSettings(F.DEFAULT_CONDITION_PRESETS),
  // The recorded condition is the setting itself (an inline condition, a
  // preset reference or none). A reference resolves through the condition
  // library, which comes from current settings (see `currentSettings`).
  [F.DEFAULT_END_CONDITION]: fromKey(
    F.DEFAULT_END_CONDITION,
    PROMPT_PROPERTIES.END_CONDITION
  ),
  [F.DEFAULT_PRE_CONDITION]: fromKey(
    F.DEFAULT_PRE_CONDITION,
    PROMPT_PROPERTIES.PRE_CONDITION
  ),
  [F.WORKTREE_PRESETS]: currentSettings(F.WORKTREE_PRESETS),
  [F.DEFAULT_WORKTREE_PRESETS]: currentSettings(F.DEFAULT_WORKTREE_PRESETS),
  [F.STEP_PRESETS]: currentSettings(F.STEP_PRESETS),
  [F.DEFAULT_STEP_PRESETS]: currentSettings(F.DEFAULT_STEP_PRESETS),
  [F.PRIOR_CONTEXT]: fromKey(F.PRIOR_CONTEXT, PROMPT_PROPERTIES.PRIOR_CONTEXT),
  [F.ERROR_BEHAVIOR]: fromKey(
    F.ERROR_BEHAVIOR,
    PROMPT_PROPERTIES.ERROR_BEHAVIOR
  ),
  [F.USAGE_GUARD]: fromKey(F.USAGE_GUARD, PROMPT_PROPERTIES.USAGE_GUARD),
  [F.TOOL_PERMISSION_MODE]: toolPermission(F.TOOL_PERMISSION_MODE),
  [F.ALLOWED_TOOLS]: toolPermission(F.ALLOWED_TOOLS),
  [F.DENIED_TOOLS]: toolPermission(F.DENIED_TOOLS),
  // v0.13.0 never seeded these, so no level recorded them: current settings.
  [F.HEADLESS_APPROVALS]: toolPermission(F.HEADLESS_APPROVALS),
  [F.HEADLESS_APPROVAL_TIMEOUT_SEC]: toolPermission(
    F.HEADLESS_APPROVAL_TIMEOUT_SEC
  ),
  // v0.13.0 never seeded this either: current settings.
  [F.MAX_STEPS]: fromKey(F.MAX_STEPS, PROMPT_PROPERTIES.MAX_STEPS),
};

/** The root as a recorded level: its settings-defaulted keys are its defaults. */
function rootLevelOf(rootFile: PromptFile): RecordedLevel {
  const runtime = (rootFile as PromptFile & { _runtime?: WorkingFileRuntime })
    ._runtime;
  const defaultedKeys = new Set(runtime?.settingsDefaultedKeys ?? []);
  const properties = workflowPropertiesOf(rootFile);
  const defaults: Record<string, unknown> = {};
  const explicit: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (defaultedKeys.has(key)) defaults[key] = value;
    else explicit[key] = value;
  }
  return { defaults, explicit };
}

/**
 * The settings snapshot of a run tree whose root has none, field by field
 * (§6.1): (1) the root's backfilled value, when the root's key is
 * settings-defaulted; (2) otherwise the value a started child recorded, the
 * earliest launch winning a conflict, and for a per-harness field (model,
 * additional arguments) only from a level whose defaults were computed for
 * that harness; (3) otherwise `live`, the current settings: a value no level
 * of the run has used yet, which a sub-workflow launched now would read too.
 *
 * Recorded values must already be in this machine's paths (a bundle import
 * restores them, `RunBundleReader.withNativeLaunchContextPaths`).
 */
export function migrateRunSettingsSnapshot(
  rootFile: PromptFile,
  children: readonly RecordedChildSettings[],
  live: SettingsDefaultsSource
): RunSettingsSnapshot {
  const levels: RecordedLevel[] = [
    rootLevelOf(rootFile),
    ...[...children]
      // Stable: launches recorded at the same time keep their given order.
      .sort((a, b) => a.launchedAt - b.launchedAt)
      .map((child) => ({
        defaults: child.settingsDefaults,
        explicit: child.explicit,
      })),
  ];
  const snapshot: Partial<RunSettingsSnapshot> = {};
  for (const field of Object.values(F)) recoverField(snapshot, field);
  return snapshot as RunSettingsSnapshot;

  function recoverField<Field extends RunSettingsSnapshotField>(
    target: Partial<RunSettingsSnapshot>,
    field: Field
  ): void {
    const value = RECOVERY[field](levels, live);
    // JSON drops `undefined`, so the stored snapshot reads back the same.
    if (value !== undefined) target[field] = structuredClone(value);
  }
}
