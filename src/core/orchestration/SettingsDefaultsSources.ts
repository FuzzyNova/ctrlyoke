import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import type { PromptFile, WorkingFile } from "../../types/CtrlYokeTypes";
import { HARNESS_IDS, type HarnessId } from "../../types/DashboardConstants";
import {
  RUN_SETTINGS_SNAPSHOT_FIELDS,
  type RunSettingsSnapshot,
  type RunSettingsSnapshotField,
  type SettingsDefaultsSource,
} from "../../types/RunSettingsSnapshot";

const F = RUN_SETTINGS_SNAPSHOT_FIELDS;

const ALL_HARNESS_IDS: readonly HarnessId[] = Object.values(HARNESS_IDS);

/** A value for every harness, read by `read(harness)`. */
function perHarness<T>(read: (harness: HarnessId) => T): Record<HarnessId, T> {
  return Object.fromEntries(
    ALL_HARNESS_IDS.map((harness) => [harness, read(harness)])
  ) as Record<HarnessId, T>;
}

/**
 * How each snapshot field is read from the live settings. The mapped type
 * requires an entry for every field of {@link RunSettingsSnapshot}, so a field
 * added there without a live read fails the type check (and a read added to
 * `SettingsDefaultsSource` has to be a snapshot field to exist at all).
 */
const LIVE_READERS: {
  readonly [
    Field in RunSettingsSnapshotField
  ]: () => RunSettingsSnapshot[Field];
} = {
  [F.DEFAULT_HARNESS]: () => ConfigurationUtils.getIntegrationMode(),
  [F.MODEL_BY_HARNESS]: () =>
    perHarness((harness) => ConfigurationUtils.getModelForHarness(harness)),
  [F.ADDITIONAL_ARGS_BY_HARNESS]: () =>
    perHarness((harness) =>
      ConfigurationUtils.getAdditionalArgsForHarness(harness)
    ),
  [F.EXECUTION_MODE]: () => ConfigurationUtils.getCliExecutionMode(),
  [F.DEFAULT_AGENT]: () => ConfigurationUtils.getDefaultAgent(),
  [F.DEFAULT_SKILLS]: () => ConfigurationUtils.getDefaultSkills(),
  [F.RESUME_SESSION]: () => ConfigurationUtils.shouldResumeExistingSession(),
  [F.MCP_SERVERS]: () => ConfigurationUtils.getDefaultMcpServers(),
  [F.HOOKS]: () => ConfigurationUtils.getDefaultHooks(),
  [F.CONDITION_PRESETS]: () => ConfigurationUtils.getConditionPresets(),
  [F.DEFAULT_CONDITION_PRESETS]: () =>
    ConfigurationUtils.getDefaultConditions(),
  [F.DEFAULT_END_CONDITION]: () =>
    ConfigurationUtils.getDefaultEndConditionSetting(),
  [F.DEFAULT_PRE_CONDITION]: () =>
    ConfigurationUtils.getDefaultPreConditionSetting(),
  [F.WORKTREE_PRESETS]: () => ConfigurationUtils.getWorktreePresets(),
  [F.DEFAULT_WORKTREE_PRESETS]: () =>
    ConfigurationUtils.getDefaultWorktreePresets(),
  [F.STEP_PRESETS]: () => ConfigurationUtils.getStepPresets(),
  [F.DEFAULT_STEP_PRESETS]: () => ConfigurationUtils.getDefaultStepPresets(),
  [F.PRIOR_CONTEXT]: () => ConfigurationUtils.getPriorContext(),
  [F.ERROR_BEHAVIOR]: () => ConfigurationUtils.getDefaultErrorBehavior(),
  [F.USAGE_GUARD]: () => ConfigurationUtils.getDefaultUsageGuard(),
  [F.TOOL_PERMISSION_MODE]: () => ConfigurationUtils.getCliToolPermissions(),
  [F.ALLOWED_TOOLS]: () => ConfigurationUtils.getCliAllowedTools(),
  [F.DENIED_TOOLS]: () => ConfigurationUtils.getCliDeniedTools(),
  [F.HEADLESS_APPROVALS]: () =>
    ConfigurationUtils.getDefaultHeadlessApprovalPolicy(),
  [F.HEADLESS_APPROVAL_TIMEOUT_SEC]: () =>
    ConfigurationUtils.getDefaultHeadlessApprovalTimeoutSec(),
  [F.MAX_STEPS]: () => ConfigurationUtils.getGlobalMaxSteps(),
};

/** Every snapshot field, in a stable order. */
const SNAPSHOT_FIELD_LIST: readonly RunSettingsSnapshotField[] =
  Object.values(F);

/**
 * Today's reads: each field comes from the live global settings when it is
 * asked for. Used for drafts and top-level loading, and to capture a snapshot.
 */
export class LiveSettingsSource implements SettingsDefaultsSource {
  read<Field extends RunSettingsSnapshotField>(
    field: Field
  ): RunSettingsSnapshot[Field] {
    return LIVE_READERS[field]();
  }
}

/** The shared live source. */
export const LIVE_SETTINGS_SOURCE: SettingsDefaultsSource =
  new LiveSettingsSource();

/**
 * Reads a stored snapshot. Values are cloned on the way out, so a caller that
 * mutates a default (a `mcpServers` array put into a working file) cannot
 * change the snapshot the rest of the run tree reads.
 */
export class SnapshotSettingsSource implements SettingsDefaultsSource {
  constructor(private readonly snapshot: Readonly<RunSettingsSnapshot>) {}

  read<Field extends RunSettingsSnapshotField>(
    field: Field
  ): RunSettingsSnapshot[Field] {
    const value = this.snapshot[field];
    return value === undefined ? value : structuredClone(value);
  }
}

/**
 * Read every global setting a run's defaults depend on, once, as plain JSON.
 * `undefined` settings are left out (JSON drops them too), so the result is
 * the same before and after it is stored in a run file.
 */
export function captureRunSettingsSnapshot(
  source: SettingsDefaultsSource = LIVE_SETTINGS_SOURCE
): RunSettingsSnapshot {
  const snapshot: Partial<RunSettingsSnapshot> = {};
  for (const field of SNAPSHOT_FIELD_LIST) {
    copyField(snapshot, source, field);
  }
  return snapshot as RunSettingsSnapshot;
}

function copyField<Field extends RunSettingsSnapshotField>(
  target: Partial<RunSettingsSnapshot>,
  source: SettingsDefaultsSource,
  field: Field
): void {
  const value = source.read(field);
  if (value !== undefined) target[field] = structuredClone(value);
}

/**
 * The one choice every preview and resolution makes: the settings a run
 * tree's defaults are computed from. A started tree (its root run file holds
 * `_runtime.settingsSnapshot`) reads that snapshot; a draft or a tree not yet
 * started reads the live settings, which is what its launch will capture.
 */
export function settingsSourceForTree(
  root: PromptFile | undefined
): SettingsDefaultsSource {
  const snapshot = (root as WorkingFile | undefined)?._runtime
    ?.settingsSnapshot;
  return snapshot ? new SnapshotSettingsSource(snapshot) : LIVE_SETTINGS_SOURCE;
}
