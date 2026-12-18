import { isRecord } from "./JsonTypeGuards";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import type {
  RunRef,
  WorkflowKey,
  WorkingFile,
  WorkflowStep,
} from "../types/CtrlYokeTypes";
import type {
  ChildRunAddress,
  ChildRunLaunchContext,
} from "../types/SubWorkflowTypes";
import {
  RUN_DEFINITION_CHANGE_SCOPES,
  RUN_DEFINITION_INTEGRITY,
  type RunDefinitionChange,
  NODE_ERROR_CODES,
} from "../types/DashboardConstants";
import { writeFileAtomic } from "./AtomicFileUtils";
import { withFileLock } from "./FileLockUtils";
import {
  assertWritableSchema,
  CURRENT_SCHEMA_VERSIONS,
  hasNewerSchema,
  PERSISTED_STORES,
} from "./PersistedSchemaGuard";
import { describeRunDefinitionChanges } from "./RunDefinitionChanges";
import { runStateWriteOptions } from "./RunStateWrites";

export { describeRunDefinitionChanges };
import { stableStringify } from "./StableJson";
import { collapseLinkedSteps } from "../types/StepPresetLinks";
import * as WorkflowPaths from "./WorkflowPaths";
import { definitionAnchorPath } from "./WorkflowPaths";
import { hasErrnoCode } from "./ErrorUtils";

/**
 * Run definition anchors: proof, kept where no harness sandbox can write, of
 * the definition ctrlyoke itself last wrote to a run or draft working file.
 *
 * The runner treats the working file as the source of truth for pending
 * steps, and the dashboard, `ctrlyoke step`, and the MCP tools all talk to it
 * through that file. In workspace storage mode the file sits inside every
 * harness's writable workspace, so an agent could otherwise give a later step
 * a raw condition script, wider tool permissions, or a new script step by
 * editing JSON. Nothing stops a process running as the same user from writing
 * the file; what this module stops is ctrlyoke *honoring* a definition none of
 * its own writers produced.
 *
 * Every write of a working file goes through {@link writeAnchoredRunDefinition}
 * (both serialization chokepoints call it), which records the definition's hash
 * and a copy of it under the user state home before the file is replaced. A
 * reader compares the file with that anchor. The copy is what makes a rejected
 * change recoverable: the live queue keeps step topology and runtime in
 * memory, but workflow-level settings (`harness`, `hooks`, `toolPermissions`,
 * `finalStep`, ...) exist only in the file, so a hash alone could detect a
 * changed setting but never put the trusted one back.
 *
 * In workspace storage mode a working file with no anchor is not trusted
 * either. The first time a run storage is checked, every run already in it is
 * anchored as it is and a baseline marker is recorded (see
 * {@link readAnchorEstablishingBaseline}), so only a run created outside
 * ctrlyoke after that point has none; otherwise an agent could forge a whole
 * new run directory instead of editing one.
 *
 * Only the definition is anchored. `_runtime` blocks are written constantly by
 * the executor and are not authored, so they are excluded; the copy keeps each
 * step's `_runtime.stepId` (unhashed) so a restore can match runtime to steps.
 * The one exception is the root's `_runtime.settingsSnapshot`, which is hashed
 * and restored like a setting: the run tree's defaults are computed from it.
 *
 * Node-only and `vscode`-free: imported by the extension, CLI and MCP bundles.
 */

/** The authored part of a working file, as anchored and hashed. */
export type RunDefinition = Record<string, unknown>;

export interface RunDefinitionAnchor {
  schemaVersion: number;
  /** `definitionRevision` of the anchored definition, for diagnostics. */
  definitionRevision: number;
  definitionHash: string;
  /**
   * Hash of the launch context the run's first manifest write recorded
   * ({@link launchContextHashFor}; a run with none records the hash of an
   * empty one). A run's manifest sits in its workspace-writable run directory,
   * so this copy, beside the definition, is what a reader checks the manifest's
   * `launchContext` against (see `RunLaunchContextReader`).
   */
  launchContextHash?: string;
  /**
   * The definition this anchor replaced, accepted only while the write that
   * replaces it is in flight: the anchor is recorded before the file is
   * replaced, so a reader may still see the old file.
   */
  previousDefinitionHash?: string;
  /** Hash of the snapshot a pending rewind can restore (`discardPendingRewind`). */
  rewindBaseHash?: string;
  recordedAt: number;
  /** The trusted definition itself, used to restore a rejected change. */
  definition: RunDefinition;
}

export type RunDefinitionVerdict =
  | { status: typeof RUN_DEFINITION_INTEGRITY.UNANCHORABLE }
  | {
      status: typeof RUN_DEFINITION_INTEGRITY.UNRECORDED;
      definitionHash: string;
    }
  | {
      status: typeof RUN_DEFINITION_INTEGRITY.TRUSTED;
      anchor: RunDefinitionAnchor;
    }
  | {
      status: typeof RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE;
      anchor: RunDefinitionAnchor;
      definitionHash: string;
      changes: RunDefinitionChange[];
    };

export type ChangedRunDefinitionVerdict = Extract<
  RunDefinitionVerdict,
  { status: typeof RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE }
>;

/** A definition ctrlyoke must not honor until the user reviews it. */
export type UntrustedRunDefinitionVerdict = Extract<
  RunDefinitionVerdict,
  {
    status:
      | typeof RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      | typeof RUN_DEFINITION_INTEGRITY.UNRECORDED;
  }
>;

export function isUntrustedRunDefinition(
  verdict: RunDefinitionVerdict
): verdict is UntrustedRunDefinitionVerdict {
  return (
    verdict.status === RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE ||
    verdict.status === RUN_DEFINITION_INTEGRITY.UNRECORDED
  );
}

/**
 * Thrown instead of writing over (and so re-anchoring) a definition that was
 * changed outside ctrlyoke, or that no ctrlyoke writer recorded. Every writer
 * builds its content from the file it just read, so writing would launder the
 * outside change into a trusted one.
 */
export class RunDefinitionChangedError extends Error {
  readonly changes: readonly RunDefinitionChange[];
  readonly unrecorded: boolean;

  constructor(
    readonly workingFilePath: string,
    verdict:
      | UntrustedRunDefinitionVerdict
      | { changes: readonly RunDefinitionChange[] }
  ) {
    const unrecorded =
      "status" in verdict &&
      verdict.status === RUN_DEFINITION_INTEGRITY.UNRECORDED;
    const changes = "changes" in verdict ? verdict.changes : [];
    super(
      unrecorded
        ? `ctrlyoke has no record of writing this run's definition, so it will not run or edit it ` +
            `until you review it. Accept it from the dashboard or with "ctrlyoke step accept-definition", ` +
            `or delete the run. (${workingFilePath})`
        : `This run's definition was changed outside ctrlyoke (${describeRunDefinitionChanges(changes)}), ` +
            `so ctrlyoke will not run or edit it until you review the change. ` +
            `Accept or restore it from the dashboard, or with "ctrlyoke step accept-definition" ` +
            `or "ctrlyoke step restore-definition". (${workingFilePath})`
    );
    this.name = "RunDefinitionChangedError";
    this.changes = changes;
    this.unrecorded = unrecorded;
  }
}

export function isRunDefinitionChangedError(
  error: unknown
): error is RunDefinitionChangedError {
  return error instanceof RunDefinitionChangedError;
}

/** Re-reads before concluding a definition changed; see {@link verifyRunDefinitionFile}. */
const VERIFY_READ_ATTEMPTS = 3;

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function definitionStep(step: unknown): unknown {
  if (!isRecord(step)) {
    return step;
  }
  const { _runtime: runtime, ...authored } = step;
  const stepId =
    isRecord(runtime) && typeof runtime.stepId === "string"
      ? runtime.stepId
      : undefined;
  return stepId === undefined
    ? authored
    : { ...authored, _runtime: { stepId } };
}

/**
 * The one workflow-level `_runtime` field that is anchored: the root run's
 * settings snapshot. A started sub-workflow's default `toolPermissions`,
 * hooks, MCP servers and `trustedExternalRoots` are computed from it, so an
 * edit to it must be caught like an edit to the root's own settings. It is
 * kept in the anchored definition under the definition's own `_runtime` (the
 * way a step keeps its `stepId`), where no authored workflow field can
 * collide with it. A file without one extracts exactly as before the
 * snapshot existed, so anchors of older runs still verify.
 */
const ANCHORED_SETTINGS_SNAPSHOT = "settingsSnapshot";

/** How a changed snapshot is named in a change report. */
const SETTINGS_SNAPSHOT_CHANGE_FIELD = `_runtime.${ANCHORED_SETTINGS_SNAPSHOT}`;

function anchoredSettingsSnapshotOf(definition: RunDefinition): unknown {
  const runtime = definition._runtime;
  return isRecord(runtime) ? runtime[ANCHORED_SETTINGS_SNAPSHOT] : undefined;
}

/**
 * The definition of a working file as anchored: everything except `_runtime`
 * blocks (a step keeps only its `stepId`, which is not hashed; the workflow
 * keeps only its settings snapshot, {@link ANCHORED_SETTINGS_SNAPSHOT}) and
 * the format stamp. Linked steps are taken as the write boundary writes them
 * (`collapseLinkedSteps`), so an expanded in-memory definition anchors and
 * hashes exactly like the file it is written as. Returned as a detached JSON
 * copy, so it hashes exactly like the bytes a reader parses.
 */
function extractRunDefinition(source: unknown): RunDefinition {
  const definition: RunDefinition = {};
  const workingFile = collapseLinkedSteps(source);
  if (!isRecord(workingFile)) {
    return definition;
  }
  const {
    _runtime: runtimeState,
    schemaVersion: _schemaVersion,
    steps,
    finalStep,
    ...workflowFields
  } = workingFile;
  Object.assign(definition, workflowFields);
  if (steps !== undefined) {
    definition.steps = Array.isArray(steps) ? steps.map(definitionStep) : steps;
  }
  if (finalStep !== undefined) {
    definition.finalStep = definitionStep(finalStep);
  }
  const settingsSnapshot = isRecord(runtimeState)
    ? runtimeState[ANCHORED_SETTINGS_SNAPSHOT]
    : undefined;
  if (settingsSnapshot !== undefined) {
    definition._runtime = { [ANCHORED_SETTINGS_SNAPSHOT]: settingsSnapshot };
  }
  return cloneJson(definition);
}

/**
 * The definition without step identities. A step's `stepId` is kept in the
 * anchored copy so a restore can hand each step back its own runtime, but it
 * is runtime identity rather than authored content: recovery backfills
 * missing ones, and it decides nothing about what a step may run.
 */
function authoredDefinition(definition: RunDefinition): RunDefinition {
  const withoutIdentity = (step: unknown) => {
    if (!isRecord(step)) return step;
    const { _runtime: _identity, ...authored } = step;
    return authored;
  };
  const { steps, finalStep, ...workflow } = definition;
  return {
    ...workflow,
    ...(Array.isArray(steps) ? { steps: steps.map(withoutIdentity) } : {}),
    ...(finalStep !== undefined
      ? { finalStep: withoutIdentity(finalStep) }
      : {}),
  };
}

/** The step IDs a definition copy carries, so a backfill refreshes the copy. */
function stepIdentityOf(definition: RunDefinition): string {
  const idOf = (step: unknown) =>
    isRecord(step) && isRecord(step._runtime) ? step._runtime.stepId : null;
  return JSON.stringify([
    Array.isArray(definition.steps) ? definition.steps.map(idOf) : [],
    idOf(definition.finalStep),
  ]);
}

function hashRunDefinition(definition: RunDefinition): string {
  return crypto
    .createHash("sha256")
    .update(stableStringify(authoredDefinition(definition)))
    .digest("hex");
}

/** Hash the JSON representation of a launch context independently of key order. */
export function launchContextHashOf(context: ChildRunLaunchContext): string {
  return crypto
    .createHash("sha256")
    .update(stableStringify(context))
    .digest("hex");
}

/** The hash an anchor records for a run: an absent context hashes as an empty one. */
export function launchContextHashFor(
  context: ChildRunLaunchContext | undefined
): string {
  return launchContextHashOf(context ?? {});
}

export type LaunchContextAnchorVerdict =
  { trusted: true } | { trusted: false; reason: string };

/**
 * Whether the launch context a run's manifest claims (`undefined` for none)
 * is the one ctrlyoke recorded when it created the run.
 *
 * - A run no anchor can address (outside run storage) has nothing to check.
 * - An anchor with a hash decides: the claim must hash to it, so an edited,
 *   added or removed context is rejected.
 * - An anchor that exists but has no hash is trusted: it predates hashing, or
 *   an older ctrlyoke rewrote it and dropped the field it did not know (the
 *   anchor format is still version 1). The hash defends against an edited
 *   **manifest**, which sits in the agent-writable run directory; the anchor
 *   lives in the user state home, and whoever can rewrite it can forge the hash
 *   too, so rejecting a hash-less anchor buys nothing against that threat and
 *   breaks mixed-version use. (Anchors may still carry a retired
 *   `launchContextBaseline` flag; it is ignored.)
 * - No anchor at all is no record, so a claimed context is rejected. A run
 *   claiming no context has nothing to reject.
 *
 * Takes no lock: it only reads, and the hash is written with the anchor
 * before the run is published.
 */
export async function verifyLaunchContextAnchor(
  workingFilePath: string,
  claimed: ChildRunLaunchContext | undefined,
  options: {
    /**
     * A missing hash is untrusted. A joined child run has no definition of its
     * own, so its launch record is all that chooses its settings; no released
     * ctrlyoke writes a child anchor, and every launch records the hash.
     */
    readonly requireHash?: boolean;
  } = {}
): Promise<LaunchContextAnchorVerdict> {
  const layout = WorkflowPaths.definitionAnchorLayout(workingFilePath);
  if (!layout) {
    return { trusted: true };
  }
  const anchor = await readAnchorEstablishingBaseline(workingFilePath, layout);
  if (!anchor) {
    return claimed
      ? { trusted: false, reason: "the run has no definition anchor" }
      : { trusted: true };
  }
  if (anchor.launchContextHash !== undefined) {
    return anchor.launchContextHash === launchContextHashFor(claimed)
      ? { trusted: true }
      : {
          trusted: false,
          reason: "it differs from the launch context ctrlyoke recorded",
        };
  }
  return options.requireHash
    ? { trusted: false, reason: "the launch record is not anchored" }
    : { trusted: true };
}

function changedFields(trusted: unknown, current: unknown): string[] {
  const trustedRecord = isRecord(trusted) ? trusted : {};
  const currentRecord = isRecord(current) ? current : {};
  const keys = new Set([
    ...Object.keys(trustedRecord),
    ...Object.keys(currentRecord),
  ]);
  return [...keys]
    .filter(
      (key) =>
        stableStringify(trustedRecord[key]) !==
        stableStringify(currentRecord[key])
    )
    .sort();
}

/** What an outside change touched, for warnings: workflow fields, then steps, then the final step. */
function diffRunDefinitions(
  trusted: RunDefinition,
  current: RunDefinition
): RunDefinitionChange[] {
  const changes: RunDefinitionChange[] = [];
  const {
    steps: trustedSteps,
    finalStep: trustedFinal,
    _runtime: _trustedRuntime,
    ...trustedWorkflow
  } = authoredDefinition(trusted);
  const {
    steps: currentSteps,
    finalStep: currentFinal,
    _runtime: _currentRuntime,
    ...currentWorkflow
  } = authoredDefinition(current);

  const workflowFields = changedFields(trustedWorkflow, currentWorkflow);
  if (
    stableStringify(anchoredSettingsSnapshotOf(trusted)) !==
    stableStringify(anchoredSettingsSnapshotOf(current))
  ) {
    workflowFields.push(SETTINGS_SNAPSHOT_CHANGE_FIELD);
  }
  if (workflowFields.length > 0) {
    changes.push({
      scope: RUN_DEFINITION_CHANGE_SCOPES.WORKFLOW,
      fields: workflowFields,
    });
  }

  const trustedList = Array.isArray(trustedSteps) ? trustedSteps : [];
  const currentList = Array.isArray(currentSteps) ? currentSteps : [];
  for (
    let index = 0;
    index < Math.max(trustedList.length, currentList.length);
    index++
  ) {
    const stepNumber = index + 1;
    if (index >= trustedList.length) {
      changes.push({
        scope: RUN_DEFINITION_CHANGE_SCOPES.STEP,
        stepNumber,
        fields: ["added"],
      });
    } else if (index >= currentList.length) {
      changes.push({
        scope: RUN_DEFINITION_CHANGE_SCOPES.STEP,
        stepNumber,
        fields: ["removed"],
      });
    } else {
      const fields = changedFields(trustedList[index], currentList[index]);
      if (fields.length > 0) {
        changes.push({
          scope: RUN_DEFINITION_CHANGE_SCOPES.STEP,
          stepNumber,
          fields,
        });
      }
    }
  }

  const finalFields = changedFields(trustedFinal, currentFinal);
  if (finalFields.length > 0) {
    changes.push({
      scope: RUN_DEFINITION_CHANGE_SCOPES.FINAL_STEP,
      fields: finalFields,
    });
  }
  return changes;
}

function parseAnchor(raw: string): RunDefinitionAnchor | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.definitionHash !== "string" ||
    !isRecord(parsed.definition)
  ) {
    return undefined;
  }
  return parsed as unknown as RunDefinitionAnchor;
}

async function readAnchorAt(
  anchorPath: string
): Promise<RunDefinitionAnchor | undefined> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(anchorPath, "utf8");
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
      return undefined;
    }
    throw error;
  }
  // Anchors are replaced atomically, so an unparseable one was damaged by
  // something outside ctrlyoke. It proves nothing, so the file it covers is
  // reviewed like an unrecorded one.
  return parseAnchor(raw);
}

/** The anchor recorded for a working file, if it has one. */
export async function readRunDefinitionAnchor(
  workingFilePath: string
): Promise<RunDefinitionAnchor | undefined> {
  const anchorPath = definitionAnchorPath(workingFilePath);
  return anchorPath ? readAnchorAt(anchorPath) : undefined;
}

async function writeAnchorAt(
  anchorPath: string,
  anchor: RunDefinitionAnchor
): Promise<void> {
  await fs.promises.mkdir(path.dirname(anchorPath), { recursive: true });
  await writeFileAtomic(
    anchorPath,
    JSON.stringify(anchor),
    runStateWriteOptions(anchorPath, "RunDefinitionAnchor")
  );
}

/**
 * Remove the anchors of runs that were deleted for good: retention pruning, or
 * a purge of Recently deleted. A run in Recently deleted keeps its anchor so a
 * restore stays trusted, and a run whose directory exists again (restored, or
 * a live run under the same reference) keeps its own. With `includeDraft`,
 * the lineage's draft anchor goes too, and the lineage's anchor directory once
 * the lineage itself is gone.
 */
export async function removeRunDefinitionAnchors(
  stateRoot: string,
  workflowKey: WorkflowKey,
  runRefs: readonly RunRef[],
  options: { includeDraft?: boolean } = {}
): Promise<void> {
  const workingFiles = runRefs.map((runRef) => ({
    workingFilePath: WorkflowPaths.runFilePath(stateRoot, workflowKey, runRef),
    ownerDir: WorkflowPaths.runDir(stateRoot, workflowKey, runRef),
  }));
  if (options.includeDraft) {
    workingFiles.push({
      workingFilePath: WorkflowPaths.draftFilePath(stateRoot, workflowKey),
      ownerDir: WorkflowPaths.draftDir(stateRoot, workflowKey),
    });
  }
  let lineageAnchorDir: string | undefined;
  for (const { workingFilePath, ownerDir } of workingFiles) {
    const anchorPath = definitionAnchorPath(workingFilePath);
    if (!anchorPath) {
      continue;
    }
    lineageAnchorDir = path.dirname(anchorPath);
    if (fs.existsSync(ownerDir)) {
      continue;
    }
    await fs.promises.rm(anchorPath, { force: true });
    await fs.promises.rm(anchorPath.slice(0, -".json".length), {
      recursive: true,
      force: true,
    });
  }
  if (
    options.includeDraft &&
    lineageAnchorDir &&
    !fs.existsSync(WorkflowPaths.lineageDir(stateRoot, workflowKey))
  ) {
    // Only an empty directory goes; anything left belongs to a live run.
    await fs.promises.rmdir(lineageAnchorDir).catch(() => undefined);
  }
}

type AnchorLayout = NonNullable<
  ReturnType<typeof WorkflowPaths.definitionAnchorLayout>
>;

interface DefinitionBaseline {
  schemaVersion: number;
  recordedAt: number;
  /** Runs and drafts the baseline sweep anchored, for diagnostics. */
  anchoredRuns: number;
}

/**
 * A working file's anchor. When it has none, the run storage's baseline is
 * established first: the first time any anchor is looked for in a run
 * storage, every run and draft already in it is anchored as it is (history
 * from before anchors, trusted as it always was) and a baseline marker is
 * recorded. Every ctrlyoke writer anchors what it writes from then on, so in
 * workspace storage mode a working file that still has no anchor was not
 * written by this ctrlyoke: an agent created it, or it was copied in.
 *
 * In user storage mode the runs live beside their anchors under the user
 * state home, so anything able to create a run there could anchor it too and
 * refusing it protects nothing. There a run with no anchor is anchored on
 * first sight instead, which is what keeps runs written by an older ctrlyoke
 * (a VS Code window not yet reloaded after an update, an older CLI) usable.
 *
 * Neither takes a working-file lock, so a caller holding one cannot deadlock
 * them. They only anchor files that have no anchor, and any writer that finds
 * no anchor waits here behind the baseline lock before writing one.
 */
async function readAnchorEstablishingBaseline(
  workingFilePath: string,
  layout: AnchorLayout
): Promise<RunDefinitionAnchor | undefined> {
  const anchor = await readAnchorAt(layout.anchorPath);
  if (
    anchor ||
    (fs.existsSync(layout.baselinePath) && !layout.runsInUserStateHome)
  ) {
    return anchor;
  }
  await fs.promises.mkdir(path.dirname(layout.baselinePath), {
    recursive: true,
  });
  await withFileLock(layout.baselinePath, async () => {
    if (fs.existsSync(layout.baselinePath)) {
      if (!fs.existsSync(layout.anchorPath) && fs.existsSync(workingFilePath)) {
        await anchorRunDefinitionOnDisk(workingFilePath);
      }
      return;
    }
    const baseline: DefinitionBaseline = {
      schemaVersion:
        CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUN_DEFINITION_BASELINE],
      recordedAt: Date.now(),
      anchoredRuns: await anchorUnrecordedHistory(layout.runsRoot),
    };
    await writeFileAtomic(
      layout.baselinePath,
      JSON.stringify(baseline),
      runStateWriteOptions(layout.baselinePath, "RunDefinitionBaseline")
    );
  });
  return readAnchorAt(layout.anchorPath);
}

/** Anchors every run and draft under `runsRoot` that has no anchor yet. */
async function anchorUnrecordedHistory(runsRoot: string): Promise<number> {
  let anchored = 0;
  for (const lineage of await readDirIfPresent(runsRoot)) {
    if (!lineage.isDirectory()) continue;
    const lineageDir = path.join(runsRoot, lineage.name);
    for (const entry of await readDirIfPresent(lineageDir)) {
      if (!entry.isDirectory()) continue;
      const runDir = path.join(lineageDir, entry.name);
      const workingFilePath = path.join(
        runDir,
        WorkflowPaths.WORKING_FILE_NAME
      );
      const anchorPath = definitionAnchorPath(workingFilePath);
      if (
        !anchorPath ||
        fs.existsSync(anchorPath) ||
        !fs.existsSync(workingFilePath) ||
        // A joined child has no definition of its own to anchor (it is the
        // root's wrapper), and a copy beside its `run.json` is derived.
        fs.existsSync(
          path.join(runDir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME)
        )
      )
        continue;
      try {
        await anchorRunDefinitionOnDisk(workingFilePath);
        anchored += 1;
      } catch {
        // Unreadable or newer files remain unanchored for review.
      }
    }
  }
  return anchored;
}

async function readDirIfPresent(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
      return [];
    }
    throw error;
  }
}

function judge(
  anchor: RunDefinitionAnchor | undefined,
  workingFile: unknown
): RunDefinitionVerdict {
  if (!anchor) {
    return {
      status: RUN_DEFINITION_INTEGRITY.UNRECORDED,
      definitionHash: hashRunDefinition(extractRunDefinition(workingFile)),
    };
  }
  // A newer ctrlyoke may anchor a different shape; this build cannot judge
  // it, and every write it would make is refused by the schema guard anyway.
  if (hasNewerSchema(PERSISTED_STORES.RUN_DEFINITION_ANCHOR, anchor)) {
    return { status: RUN_DEFINITION_INTEGRITY.TRUSTED, anchor };
  }
  const definition = extractRunDefinition(workingFile);
  const definitionHash = hashRunDefinition(definition);
  if (
    definitionHash === anchor.definitionHash ||
    definitionHash === anchor.previousDefinitionHash
  ) {
    return { status: RUN_DEFINITION_INTEGRITY.TRUSTED, anchor };
  }
  return {
    status: RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE,
    anchor,
    definitionHash,
    changes: diffRunDefinitions(anchor.definition, definition),
  };
}

/**
 * Read a working file and compare it with its anchor, without a lock.
 *
 * Writers record the anchor before replacing the file, so reading the file
 * first and the anchor second is consistent for one write in flight (the old
 * file still matches `previousDefinitionHash`). Two writes landing between the
 * two reads can still produce a false mismatch, so a mismatch is only believed
 * once it repeats on fresh reads; a real outside change always repeats.
 * Returns `undefined` when the file does not exist.
 */
export async function verifyRunDefinitionFile(
  workingFilePath: string
): Promise<
  { verdict: RunDefinitionVerdict; workingFile: WorkingFile } | undefined
> {
  const layout = WorkflowPaths.definitionAnchorLayout(workingFilePath);
  let result:
    { verdict: RunDefinitionVerdict; workingFile: WorkingFile } | undefined;
  for (let attempt = 0; attempt < VERIFY_READ_ATTEMPTS; attempt++) {
    let raw: string;
    try {
      raw = await fs.promises.readFile(workingFilePath, "utf8");
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
        return undefined;
      }
      throw error;
    }
    const workingFile = JSON.parse(raw) as WorkingFile;
    const verdict: RunDefinitionVerdict = layout
      ? judge(
          await readAnchorEstablishingBaseline(workingFilePath, layout),
          workingFile
        )
      : { status: RUN_DEFINITION_INTEGRITY.UNANCHORABLE };
    result = { verdict, workingFile };
    if (!isUntrustedRunDefinition(verdict)) {
      return result;
    }
  }
  return result;
}

/**
 * `current`'s workflow `_runtime` with the anchored settings snapshot in place
 * of its own: one an outside writer added is dropped, one it changed or
 * removed comes back.
 */
function runtimeWithTrustedSnapshot(
  current: WorkingFile["_runtime"],
  trustedSnapshot: unknown
): WorkingFile["_runtime"] {
  if (!current && trustedSnapshot === undefined) return undefined;
  const { [ANCHORED_SETTINGS_SNAPSHOT]: _untrusted, ...runtime } =
    current ?? ({} as NonNullable<WorkingFile["_runtime"]>);
  return {
    ...runtime,
    ...(trustedSnapshot !== undefined
      ? { [ANCHORED_SETTINGS_SNAPSHOT]: trustedSnapshot }
      : {}),
  } as WorkingFile["_runtime"];
}

/**
 * The trusted definition from `anchor`, carrying `current`'s runtime: the
 * workflow `_runtime` (but for its anchored settings snapshot, which comes
 * from the anchor), and each step's `_runtime` by `stepId`. Fields an outside
 * writer added are dropped and fields it changed or removed come back.
 */
export function restoreTrustedRunDefinition(
  current: WorkingFile,
  anchor: RunDefinitionAnchor
): WorkingFile {
  const { _runtime: anchoredRuntime, ...anchoredDefinition } =
    anchor.definition;
  const trusted = cloneJson(anchoredDefinition) as unknown as WorkingFile;
  const anchoredSnapshot = isRecord(anchoredRuntime)
    ? anchoredRuntime[ANCHORED_SETTINGS_SNAPSHOT]
    : undefined;
  const trustedSnapshot =
    anchoredSnapshot === undefined ? undefined : cloneJson(anchoredSnapshot);
  const runtimeByStepId = new Map<string, WorkflowStep["_runtime"]>();
  for (const step of current.steps ?? []) {
    const stepId = step._runtime?.stepId;
    if (stepId !== undefined) {
      runtimeByStepId.set(stepId, step._runtime);
    }
  }
  const steps = (trusted.steps ?? []).map((step) => {
    const stepId = step._runtime?.stepId;
    const runtime =
      stepId === undefined ? undefined : runtimeByStepId.get(stepId);
    return runtime ? { ...step, _runtime: runtime } : step;
  });
  const finalStep =
    trusted.finalStep && current.finalStep?._runtime
      ? {
          ...trusted.finalStep,
          _runtime: {
            ...current.finalStep._runtime,
            ...trusted.finalStep._runtime,
          },
        }
      : trusted.finalStep;
  const runtime = runtimeWithTrustedSnapshot(current._runtime, trustedSnapshot);
  return {
    ...trusted,
    ...(trusted.steps ? { steps } : {}),
    ...(finalStep ? { finalStep } : {}),
    ...(runtime ? { _runtime: runtime } : {}),
  };
}

/**
 * Whether the only outside change in `verdict` is a settings snapshot the
 * anchor never covered: the file holds one, the anchor holds none, and
 * without it the file is exactly the anchored definition.
 *
 * Only a run written before the snapshot was anchored (an unreleased
 * development build recorded snapshots in an unanchored `_runtime`) has that
 * shape legitimately, but an outside writer adding a snapshot to an older
 * root looks the same, so the snapshot is never believed: the caller restores
 * the trusted definition (which drops it, {@link restoreTrustedRunDefinition})
 * and records a snapshot of its own, in an anchored write. Every reader still
 * sees such a file as changed until that happens.
 */
export function isUnanchoredSettingsSnapshotOnly(
  verdict: RunDefinitionVerdict,
  workingFile: unknown
): boolean {
  if (verdict.status !== RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE) {
    return false;
  }
  const definition = extractRunDefinition(workingFile);
  if (
    anchoredSettingsSnapshotOf(verdict.anchor.definition) !== undefined ||
    anchoredSettingsSnapshotOf(definition) === undefined
  ) {
    return false;
  }
  const { _runtime: _snapshot, ...withoutSnapshot } = definition;
  const hash = hashRunDefinition(withoutSnapshot);
  return (
    hash === verdict.anchor.definitionHash ||
    hash === verdict.anchor.previousDefinitionHash
  );
}

export interface AnchoredWriteOptions {
  /**
   * Replace the file even when its current definition was changed outside
   * ctrlyoke. Only for writers whose content does not derive from that
   * change: a restore, a user's accept, or the live queue (which reads through
   * the restoring reader).
   */
  overwriteChangedDefinition?: boolean;
  /** Set (string) or clear (`null`) the pending-rewind base; omitted keeps it. */
  rewindBaseHash?: string | null;
  /**
   * The {@link launchContextHashFor} of the context this write's run
   * manifest records. Only the writer that creates a run's manifest sets it;
   * omitted keeps the anchor's.
   */
  launchContextHash?: string;
}

/**
 * Record the anchor for `workingFile` and then run `write`, which replaces the
 * working file with exactly that content. Callers hold the working-file lock.
 *
 * Refuses (with {@link RunDefinitionChangedError}) to replace a file whose
 * current definition changed outside ctrlyoke or was never recorded by it,
 * unless the caller says its content does not derive from that file. A file
 * that does not exist yet is simply written. If `write` fails, the previous
 * anchor is put back; otherwise the in-flight `previousDefinitionHash` is
 * dropped so a reverted outside edit can never pass as the old definition.
 */
export async function writeAnchoredRunDefinition(
  workingFilePath: string,
  workingFile: WorkingFile,
  write: () => Promise<void>,
  options: AnchoredWriteOptions = {}
): Promise<void> {
  const layout = WorkflowPaths.definitionAnchorLayout(workingFilePath);
  if (!layout) {
    await write();
    return;
  }
  const { anchorPath } = layout;

  const existing = await readAnchorEstablishingBaseline(
    workingFilePath,
    layout
  );
  assertWritableSchema(
    PERSISTED_STORES.RUN_DEFINITION_ANCHOR,
    existing,
    anchorPath
  );
  if (!options.overwriteChangedDefinition) {
    const current = await readJsonIfPresent(workingFilePath);
    if (current !== undefined) {
      const verdict = judge(existing, current);
      if (isUntrustedRunDefinition(verdict)) {
        throw new RunDefinitionChangedError(workingFilePath, verdict);
      }
    }
  }

  const definition = extractRunDefinition(workingFile);
  const definitionHash = hashRunDefinition(definition);
  const rewindBaseHash =
    options.rewindBaseHash === undefined
      ? existing?.rewindBaseHash
      : (options.rewindBaseHash ?? undefined);
  const launchContextHash =
    options.launchContextHash ?? existing?.launchContextHash;
  if (
    existing &&
    existing.definitionHash === definitionHash &&
    existing.launchContextHash === launchContextHash &&
    existing.rewindBaseHash === rewindBaseHash &&
    existing.previousDefinitionHash === undefined &&
    stepIdentityOf(existing.definition) === stepIdentityOf(definition)
  ) {
    // Runtime-only writes (most of them) leave the anchor alone.
    await write();
    return;
  }

  const anchor: RunDefinitionAnchor = {
    schemaVersion:
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUN_DEFINITION_ANCHOR],
    definitionRevision: workingFile.definitionRevision ?? 1,
    definitionHash,
    ...(launchContextHash !== undefined ? { launchContextHash } : {}),
    ...(existing && existing.definitionHash !== definitionHash
      ? { previousDefinitionHash: existing.definitionHash }
      : {}),
    ...(rewindBaseHash !== undefined ? { rewindBaseHash } : {}),
    recordedAt: Date.now(),
    definition,
  };
  await writeAnchorAt(anchorPath, anchor);
  try {
    await write();
  } catch (error) {
    await (
      existing
        ? writeAnchorAt(anchorPath, existing)
        : fs.promises.rm(anchorPath, { force: true })
    ).catch(() => undefined);
    throw error;
  }
  if (anchor.previousDefinitionHash !== undefined) {
    const { previousDefinitionHash: _settled, ...settled } = anchor;
    await writeAnchorAt(anchorPath, settled);
  }
}

export interface AnchorOnDiskOptions {
  /**
   * A user accepting a run ctrlyoke had no record of vouches for its manifest
   * as it is: the hash of the context it claims. Used only when the anchor has
   * nothing recorded yet.
   */
  launchContextHash?: string;
}

function launchContextFieldsOnDisk(
  existing: RunDefinitionAnchor | undefined,
  options: AnchorOnDiskOptions
): Pick<RunDefinitionAnchor, "launchContextHash"> {
  const launchContextHash =
    existing?.launchContextHash ?? options.launchContextHash;
  return launchContextHash !== undefined ? { launchContextHash } : {};
}

/**
 * Anchor the definition currently on disk as trusted without rewriting the
 * file: a user accepting an outside change or an unrecorded run, or the
 * baseline sweep of history that predates anchors. Callers hold the
 * working-file lock, except that sweep.
 */
export async function anchorRunDefinitionOnDisk(
  workingFilePath: string,
  options: AnchorOnDiskOptions = {}
): Promise<void> {
  const anchorPath = definitionAnchorPath(workingFilePath);
  if (!anchorPath) {
    return;
  }
  const current = await readJsonIfPresent(workingFilePath);
  if (current === undefined) {
    return;
  }
  const existing = await readAnchorAt(anchorPath);
  assertWritableSchema(
    PERSISTED_STORES.RUN_DEFINITION_ANCHOR,
    existing,
    anchorPath
  );
  const definition = extractRunDefinition(current);
  await writeAnchorAt(anchorPath, {
    schemaVersion:
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUN_DEFINITION_ANCHOR],
    definitionRevision: (current as WorkingFile).definitionRevision ?? 1,
    definitionHash: hashRunDefinition(definition),
    ...launchContextFieldsOnDisk(existing, options),
    ...(existing?.rewindBaseHash !== undefined
      ? { rewindBaseHash: existing.rewindBaseHash }
      : {}),
    recordedAt: Date.now(),
    definition,
  });
}

/**
 * Throw unless `snapshot` is the pending-rewind base this run's anchor
 * recorded when the rewind began. The snapshot sits beside the run file, so
 * restoring it unchecked would trust whatever was written there. A rewind
 * begun before anchors existed has no recorded base and is accepted.
 */
export async function assertTrustedRewindBase(
  workingFilePath: string,
  snapshot: WorkingFile
): Promise<void> {
  const anchor = await readRunDefinitionAnchor(workingFilePath);
  if (!anchor?.rewindBaseHash) {
    return;
  }
  const definition = extractRunDefinition(snapshot);
  if (hashRunDefinition(definition) !== anchor.rewindBaseHash) {
    throw new RunDefinitionChangedError(workingFilePath, {
      changes: diffRunDefinitions(anchor.definition, definition),
    });
  }
}

/** Hash of the definition `workingFile` carries, as anchors record it. */
export function runDefinitionHashOf(workingFile: WorkingFile): string {
  return hashRunDefinition(extractRunDefinition(workingFile));
}

async function readJsonIfPresent(filePath: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(filePath, "utf8");
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
      return undefined;
    }
    throw error;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // An unparseable file has no definition to launder; the write replaces it.
    return undefined;
  }
}

/**
 * Remove the anchors of one deleted child attempt: its own anchor and the
 * subtree holding its descendants' (`<anchors>/<key>/<runRef>/children/...`).
 * A sibling attempt and the parent's anchor are untouched. An attempt whose
 * directory exists again keeps its anchors, like `removeRunDefinitionAnchors`.
 */
export async function removeChildRunDefinitionAnchors(
  stateRoot: string,
  address: ChildRunAddress
): Promise<void> {
  const anchorPath = definitionAnchorPath(
    WorkflowPaths.runStatePath(stateRoot, address)
  );
  if (
    !anchorPath ||
    fs.existsSync(WorkflowPaths.runAddressDir(stateRoot, address))
  ) {
    return;
  }
  await fs.promises.rm(anchorPath, { force: true });
  await fs.promises.rm(anchorPath.slice(0, -".json".length), {
    recursive: true,
    force: true,
  });
}

/** Anchor a joined launch's identity without writing a child definition file. */
export async function writeChildLaunchAnchor(
  stateRoot: string,
  address: ChildRunAddress,
  launchContext: ChildRunLaunchContext | undefined,
  publish: () => Promise<void>
): Promise<void> {
  await writeAnchoredRunDefinition(
    WorkflowPaths.runStatePath(stateRoot, address),
    {} as WorkingFile,
    publish,
    {
      overwriteChangedDefinition: true,
      launchContextHash: launchContextHashFor(launchContext),
    }
  );
}
