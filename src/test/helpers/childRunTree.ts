import {
  captureRunSettingsSnapshot,
  LIVE_SETTINGS_SOURCE,
} from "../../core/orchestration/SettingsDefaultsSources";
import type { RunSettingsSnapshot } from "../../types/RunSettingsSnapshot";
import { projectInlineDefinition } from "../../core/InlineProjection";
import type { PromptFile } from "../../types/CtrlYokeTypes";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { buildChildDefinitionSnapshot } from "../../core/ChildDefinitionBuilder";
import {
  resolveChildLaunch,
  ChildRunStore,
} from "../../core/orchestration/ChildRunStore";
import { withoutChildRunName } from "../../core/WorkingFileManager";
import {
  writeChildRunStateFile,
  childRunStateOf,
} from "../../core/orchestration/ChildRunStateFile";
import { withInlineDefinitionIdentities } from "../../core/InlineIdentity";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  type SubWorkflowStep,
  type WorkflowStep,
  type RunRef,
  type WorkflowKey,
  type WorkingFile,
} from "../../types/CtrlYokeTypes";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import {
  EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type {
  ChildDefinitionInputs,
  ChildRunLaunchContext,
  ChildRunPath,
  ChildDefinitionSeed,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "./trustedRunFile";
import {
  parseChildRunSegment,
  resolveChildSegmentStep,
} from "../../utils/ChildRunAddress";

/**
 * A run address's own `workflow.ctrlyoke.json` path. A joined child has none
 * (its state is `run.json`), so only tests that fabricate an unreadable child
 * directory or a root run file build one; production code must not
 * (`ChildRunOwnFileGuard.test.ts`).
 */
export function runAddressFilePath(root: string, address: RunAddress): string {
  return path.join(
    WorkflowPaths.runAddressDir(root, address),
    WorkflowPaths.WORKING_FILE_NAME
  );
}

/** {@link runAddressFilePath} for a child run named by its tree path. */
export function childRunFilePath(
  root: string,
  key: WorkflowKey,
  ref: RunRef,
  childPath: ChildRunPath
): string {
  return path.join(
    WorkflowPaths.childRunDir(root, key, ref, childPath),
    WorkflowPaths.WORKING_FILE_NAME
  );
}

export interface ChildRunFixture {
  stateRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  child: ChildRunPath;
  state?: ExecutionState;
  /**
   * Recorded runtime by body step id (see {@link JoinedChildFixture}); read
   * by {@link writeReadableChildRunFixture} only.
   */
  runtimeById?: Record<string, Record<string, unknown>>;
  /** One recorded CLI output event per command, at queue step 0. */
  commands?: readonly string[];
  launchContext?: ChildRunLaunchContext;
  /** Write only the run file, like a synthetic tree that never ran. */
  runFileOnly?: boolean;
  /**
   * Store the child's runtime in `run.json` and remove its run file, the
   * joined layout without a root wrapper: for readers that take a child's
   * state and timeline only (bundles, stale reclaim). Without it the child
   * has no `run.json` (only a stray own run file), for unreadable-child tests.
   */
  stateOnly?: boolean;
}

/**
 * Writes one child run directory: a trusted (anchored) own run file at its
 * tree path, plus a manifest and timeline that name the root key and the
 * root's `runId`. With no `run.json` this is an unreadable child (skipped when
 * listed, refused when addressed); see {@link ChildRunFixture.stateOnly} for
 * a child whose state is in `run.json` instead. The root run must already
 * exist.
 */
export async function writeChildRunFixture(fixture: ChildRunFixture): Promise<{
  dir: string;
  runFilePath: string;
  statePath: string;
  manifestPath?: string;
}> {
  const { stateRoot, workflowKey, runRef, child } = fixture;
  const state = fixture.state ?? EXECUTION_STATES.COMPLETED;
  const runFilePath = childRunFilePath(stateRoot, workflowKey, runRef, child);
  const dir = path.dirname(runFilePath);
  const statePath = path.join(dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME);
  const file: WorkingFile = {
    steps: [
      {
        prompt: `child step ${child.length}`,
        ...(fixture.stateOnly
          ? { _runtime: { stepId: "s1", startedAt: 110, completedAt: 120 } }
          : {}),
      },
    ],
    startedAt: 100,
    definitionRevision: 1,
    _runtime: { currentIndex: 1, executionState: state },
  };
  await writeTrustedRunFile(runFilePath, file, {
    launchContext: fixture.launchContext,
  });
  if (fixture.stateOnly) {
    await fs.rm(runFilePath);
    await ChildRunStore.writeState(
      stateRoot,
      childAddressOf({ workflowKey, runRef }, child),
      childRunStateOf(file)
    );
  }
  if (fixture.runFileOnly) return { dir, runFilePath, statePath };

  const recorder = new TimelineRecorder();
  const rootManifest = await recorder.readManifest(
    WorkflowPaths.manifestPath(stateRoot, workflowKey, runRef)
  );
  const manifestPath = await recorder.initializeRunAt(
    dir,
    workflowKey,
    rootManifest.runId,
    100,
    state,
    1,
    undefined,
    fixture.launchContext
  );
  await recorder.appendEvents(
    manifestPath,
    (fixture.commands ?? []).map((cliCommand, index) => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 150 + index,
      target: { kind: "queue" as const, stepIndex: 0 },
      attemptIndex: index,
      definitionRevision: 1,
      payload: {
        cliOutput: { cliCommand, elapsed: 1, isStreaming: false },
      },
    }))
  );
  await recorder.updateManifest(manifestPath, (manifest) => ({
    ...manifest,
    completedAt: 200,
    executionState: state,
    stepCount: 1,
  }));
  return { dir, runFilePath, statePath, manifestPath };
}

/** Writes a file inside a child's `.staging-*` sibling, which must never be exported. */
export async function writeStagingChildDir(
  stateRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef,
  segment: string
): Promise<string> {
  const stagingDir = path.join(
    WorkflowPaths.runDir(stateRoot, workflowKey, runRef),
    "children",
    segment,
    ".staging-abc123"
  );
  await fs.mkdir(stagingDir, { recursive: true });
  await fs.writeFile(path.join(stagingDir, "leftover.txt"), "partial");
  return stagingDir;
}

async function readJson<T>(filePath: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

/** Every `.runs` directory under `dir` (workspace or user-mode state). */
async function findRunsRoots(dir: string, depth = 6): Promise<string[]> {
  if (depth < 0) return [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = path.join(dir, entry.name);
    if (entry.name === ".runs") found.push(child);
    else if (entry.name !== "node_modules" && entry.name !== ".git")
      found.push(...(await findRunsRoots(child, depth - 1)));
  }
  return found;
}

/**
 * The design §8 invariant, for every child under `dir`: its directory holds a
 * `run.json` and **no** `workflow.ctrlyoke.json`, and it still reads through
 * `ChildRunStore` with its launch record believed at every level (the child's
 * anchor, which holds `launchContextHash`, outlives the copy it was named
 * for). Nothing writes a self-contained child any more. Run it after a
 * scenario, before its workspace is removed.
 */
export async function assertNoChildRunCopies(dir: string): Promise<{
  checked: number;
}> {
  let checked = 0;
  // User-mode run storage for `dir` lives under the state home, not in it.
  const runsRoots = new Set(await findRunsRoots(dir));
  // The run storage `dir` resolves to is the one `ChildRunStore` can be asked
  // about with `dir` as its state root.
  let stateRunsRoot: string | undefined;
  try {
    stateRunsRoot = WorkflowPaths.runsRoot(dir);
    runsRoots.add(stateRunsRoot);
  } catch {
    // Not a workspace run storage can be resolved for.
  }
  for (const runsRoot of runsRoots) {
    for (const lineage of await fs.readdir(runsRoot).catch(() => [])) {
      const lineageDir = path.join(runsRoot, lineage);
      for (const runRef of await fs.readdir(lineageDir).catch(() => [])) {
        if (!runRef.startsWith("run-")) continue;
        const runDir = path.join(lineageDir, runRef);
        const rootPath = path.join(runDir, WorkflowPaths.WORKING_FILE_NAME);
        const parsedRoot =
          WorkflowPaths.parseWorkingFileAddressFromPath(rootPath);
        if (!(await readJson<WorkingFile>(rootPath)) || !parsedRoot?.runRef)
          continue;
        const rootAddress = {
          workflowKey: parsedRoot.workflowKey,
          runRef: parsedRoot.runRef,
        };
        for await (const child of WorkflowPaths.listChildRunDirs(runDir)) {
          const label = `${lineage}/${runRef}/${child.path
            .map((entry) => `${entry.segment}/${entry.attempt}`)
            .join("/")}`;
          await assert.rejects(
            fs.access(path.join(child.dir, WorkflowPaths.WORKING_FILE_NAME)),
            { code: "ENOENT" },
            `${label}: a joined child must not write workflow.ctrlyoke.json`
          );
          await fs.access(
            path.join(child.dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME)
          );
          if (runsRoot === stateRunsRoot) {
            const chain = await ChildRunStore.readLaunchChain(
              dir,
              childAddressOf(rootAddress, child.path)
            );
            for (const level of chain.levels)
              assert.strictEqual(
                level.rejection,
                undefined,
                `${label}: the launch record is not believed`
              );
          }
          checked++;
        }
      }
    }
  }
  return { checked };
}

/** One inline step of a joined child's body: its stable id, prompt and recorded runtime. */
export interface JoinedBodyStep {
  stepId: string;
  prompt: string;
  /** Extra `_runtime` (timings, a nested child's `childRun`, ...). */
  runtime?: Record<string, unknown>;
}

/**
 * An inline `type: workflow` wrapper whose body holds `body`, with a stable id
 * on the wrapper and on each body step, as a started run stores it. Put it in
 * the container's `steps` before writing the children. A body entry may itself
 * be a nested wrapper.
 */
export function inlineWrapperStep(
  stepId: string,
  body: readonly (
    Pick<JoinedBodyStep, "stepId" | "prompt"> | SubWorkflowStep
  )[],
  runtime: Record<string, unknown> = {}
): SubWorkflowStep & { workflow: { steps: WorkflowStep[] } } {
  return {
    type: "workflow",
    workflow: {
      steps: body.map((entry) =>
        "prompt" in entry
          ? {
              prompt: entry.prompt,
              _runtime: { stepId: entry.stepId },
            }
          : entry
      ),
    },
    _runtime: { stepId, ...runtime },
  };
}

export interface JoinedChildFixture {
  stateRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** The child to write; every ancestor level must already be written. */
  child: ChildRunPath;
  /** The wrapper as its container holds it (see {@link inlineWrapperStep}). */
  wrapper: SubWorkflowStep;
  /** Recorded runtime by body step id (default: finished at queue position). */
  runtimeById?: Record<string, Record<string, unknown>>;
  state?: ExecutionState;
  currentIndex?: number;
  /** Extra run-level `_runtime` (a worktree record, ...). */
  runtime?: Record<string, unknown>;
  /** One recorded CLI output event per command, at queue step 0. */
  commands?: readonly string[];
  /** Launch record fields besides `definitionInputs` (`parentScope`, ...). */
  launchExtra?: Partial<ChildRunLaunchContext>;
  /**
   * Body step ids appended after the launch: left out of the manifest's
   * `initialDefinition`, and present in a revision-2 child definition snapshot
   * committed to the timeline, as a follow-up through the transaction leaves
   * them (design §5.5).
   */
  followUpStepIds?: readonly string[];
  /**
   * The launch as recorded, in place of one resolved here: a tree a v0.13.0
   * ctrlyoke started (`v013ChildLaunch`) records its own defaults.
   */
  launch?: { inputs: ChildDefinitionInputs; definition: PromptFile };
  /** The child's manifest `startedAt` (default 100). */
  startedAt?: number;
}

/**
 * Writes a joined child (design §3) the way phase 4 stores it and the way
 * 17b will leave it: `run.json`, a manifest whose launch record carries
 * `definitionInputs` (vouched for by the child's anchor), and **no**
 * `workflow.ctrlyoke.json`. Its definition is the root run file's wrapper, so
 * a reader that opens `workflow.ctrlyoke.json` finds nothing. The root run
 * and any ancestor level must already exist.
 */
export async function writeJoinedChildRunFixture(
  fixture: JoinedChildFixture
): Promise<{ dir: string; statePath: string; manifestPath: string }> {
  const { stateRoot, workflowKey, runRef, child } = fixture;
  const state = fixture.state ?? EXECUTION_STATES.COMPLETED;
  const copyPath = childRunFilePath(stateRoot, workflowKey, runRef, child);
  const dir = path.dirname(copyPath);
  const statePath = path.join(dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME);
  const seed: ChildDefinitionSeed =
    typeof fixture.wrapper.workflow === "string"
      ? {
          source: "file",
          wrapper: fixture.wrapper,
          displayName: `child ${child.length}`,
        }
      : {
          wrapper: {
            ...fixture.wrapper,
            workflow: withInlineDefinitionIdentities(fixture.wrapper.workflow),
          },
          inherited: {},
          displayName: `child ${child.length}`,
        };
  const { inputs, definition } =
    fixture.launch ?? resolveChildLaunch(seed, {}, LIVE_SETTINGS_SOURCE);
  const launchContext: ChildRunLaunchContext = {
    ...fixture.launchExtra,
    definitionInputs: inputs,
  };
  const currentIndex = fixture.currentIndex ?? (definition.steps ?? []).length;
  const steps = (definition.steps ?? []).map((step, index) => {
    const stepId = step._runtime?.stepId;
    const recorded = stepId ? fixture.runtimeById?.[stepId] : undefined;
    return {
      ...step,
      _runtime: {
        stepId,
        ...(recorded ??
          (index < currentIndex ? { startedAt: 110, completedAt: 120 } : {})),
      },
    };
  });
  const file: WorkingFile = {
    ...definition,
    startedAt: 100,
    definitionRevision: 1,
    steps,
    _runtime: { currentIndex, executionState: state, ...fixture.runtime },
  };
  // The anchor vouches for the launch record; the file it was written
  // beside is then removed, so the child holds only what 17b leaves.
  await writeTrustedRunFile(copyPath, file, { launchContext });
  await fs.rm(copyPath);
  const followUps = new Set(fixture.followUpStepIds ?? []);
  const timelineRevision = followUps.size > 0 ? 2 : 1;
  await ChildRunStore.writeState(
    stateRoot,
    childAddressOf({ workflowKey, runRef }, child),
    { ...childRunStateOf(withoutChildRunName(file)), timelineRevision }
  );
  const recorder = new TimelineRecorder();
  const rootManifest = await recorder.readManifest(
    WorkflowPaths.manifestPath(stateRoot, workflowKey, runRef)
  );
  const manifestPath = await recorder.initializeRunAt(
    dir,
    workflowKey,
    rootManifest.runId,
    fixture.startedAt ?? 100,
    state,
    1,
    buildChildDefinitionSnapshot("child", {
      ...file,
      steps: steps.filter(
        (step) => !followUps.has(step._runtime?.stepId ?? "")
      ),
    }),
    launchContext
  );
  if (followUps.size > 0)
    await recorder.commitDefinitionRevisionIfNewer(
      manifestPath,
      timelineRevision,
      buildChildDefinitionSnapshot("child", file),
      140
    );
  await recorder.appendEvents(
    manifestPath,
    (fixture.commands ?? []).map((cliCommand, index) => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 150 + index,
      target: { kind: "queue" as const, stepIndex: 0 },
      attemptIndex: index,
      definitionRevision: 1,
      payload: {
        cliOutput: { cliCommand, elapsed: 1, isStreaming: false },
      },
    }))
  );
  await recorder.updateManifest(manifestPath, (manifest) => ({
    ...manifest,
    completedAt: 200,
    executionState: state,
    stepCount: steps.length,
  }));
  return { dir, statePath, manifestPath };
}

/**
 * Asserts a joined child's directory holds its `run.json` and no
 * `workflow.ctrlyoke.json`. The `run.json` check is what keeps a directory that
 * does not exist (a wrong path) from passing.
 */
export async function assertNoDerivedCopy(dir: string): Promise<void> {
  await fs.access(path.join(dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME));
  await assert.rejects(
    () => fs.access(path.join(dir, WorkflowPaths.WORKING_FILE_NAME)),
    { code: "ENOENT" },
    `${dir} must hold no derived workflow.ctrlyoke.json`
  );
}

/**
 * A root run for a joined tree: its anchored run file, a manifest (`runId` 1)
 * and the lineage descriptor, so a reader can resolve the lineage. `steps`
 * holds the inline wrappers the children are joined from.
 */
export async function writeRootRunFixture(options: {
  stateRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  steps: WorkflowStep[];
  state?: ExecutionState;
  /**
   * The settings the run started with (`_runtime.settingsSnapshot`): current
   * settings by default, `null` for a root a v0.13.0 ctrlyoke wrote (none).
   */
  settingsSnapshot?: RunSettingsSnapshot | null;
}): Promise<{ runFilePath: string; manifestPath: string }> {
  const { stateRoot, workflowKey, runRef, steps } = options;
  const state = options.state ?? EXECUTION_STATES.COMPLETED;
  const settingsSnapshot =
    options.settingsSnapshot === undefined
      ? captureRunSettingsSnapshot()
      : options.settingsSnapshot;
  const runFilePath = WorkflowPaths.runFilePath(stateRoot, workflowKey, runRef);
  await writeTrustedRunFile(runFilePath, {
    steps,
    startedAt: 1,
    definitionRevision: 1,
    _runtime: {
      currentIndex: steps.length,
      executionState: state,
      ...(settingsSnapshot ? { settingsSnapshot } : {}),
    },
  });
  await fs.writeFile(
    WorkflowPaths.descriptorPath(stateRoot, workflowKey),
    JSON.stringify({
      schemaVersion: 1,
      workflowKey,
      workflowName: "Tree",
      isFavorite: false,
      createdAt: 1,
      lastModifiedAt: 1,
      latestRunRef: runRef,
      nextRunId: 2,
      revision: 1,
    }),
    "utf8"
  );
  const manifestPath = await new TimelineRecorder().initializeRunAt(
    path.dirname(runFilePath),
    workflowKey,
    1,
    1,
    state,
    1,
    { workflowName: "tree", steps }
  );
  return { runFilePath, manifestPath };
}

/**
 * Orphans the joined children of root step `index` the way a stopped parent
 * may (plan, "Round 15 deviations"): the wrapper becomes a file step with its
 * runtime kept, through an anchored write, as an edit through ctrlyoke is.
 */
export async function orphanRootWrapper(
  runFilePath: string,
  index: number
): Promise<void> {
  const rootFile: WorkingFile = JSON.parse(
    await fs.readFile(runFilePath, "utf8")
  );
  const steps = [...(rootFile.steps ?? [])];
  steps[index] = {
    type: "workflow",
    workflow: "other.ctrlyoke.json",
    _runtime: steps[index]._runtime,
  };
  await writeTrustedRunFile(runFilePath, { ...rootFile, steps });
}

/**
 * Edits a joined child's launch record in its manifest behind ctrlyoke's
 * back, so it no longer matches the hash its anchor recorded (§3.4).
 */
export async function tamperJoinedLaunchRecord(
  manifestPath: string
): Promise<void> {
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.launchContext.definitionInputs.displayName = "forged";
  await fs.writeFile(manifestPath, JSON.stringify(manifest), "utf8");
}

/**
 * The run file a queue's `workingFilePath` stands for: a root run or draft
 * as it is on disk, a joined child as `ChildRunStore` joins it (its path is
 * its `run.json`, which is not a run file). Tests read through this rather
 * than opening the path; a missing child state is an error.
 */
export async function readRunFileOfQueuePath(
  stateRoot: string,
  workingFilePath: string
): Promise<WorkingFile> {
  const address = WorkflowPaths.parseRunAddressFromWorkingFile(
    stateRoot,
    workingFilePath
  );
  if (!address) return JSON.parse(await fs.readFile(workingFilePath, "utf8"));
  return ChildRunStore.readRunFile(stateRoot, address);
}

/** A synthetic file wrapper; no source file is read or written. */
export function fileWrapperStep(
  stepId: string,
  body: Parameters<typeof inlineWrapperStep>[1],
  sourcePath: string
): SubWorkflowStep {
  const inline = inlineWrapperStep(stepId, body);
  return {
    ...inline,
    workflow: sourcePath,
    resolvedWorkflow: {
      definition: {
        steps: inline.workflow.steps,
      },
      sourcePath,
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    },
  };
}

/** A readable child fixture for display/transport tests, with state and a launch snapshot. */
export async function writeReadableChildRunFixture(fixture: ChildRunFixture) {
  const own = fixture.child.at(-1)!;
  const parent = WorkflowPaths.parentAddressOf(
    childAddressOf(fixture, fixture.child)
  );
  const parentFile = await ChildRunStore.readRunFileForDisplay(
    fixture.stateRoot,
    parent
  );
  const found =
    parseChildRunSegment(own.segment)?.pass !== undefined
      ? parentFile.finalStep
      : resolveChildSegmentStep(parentFile.steps ?? [], own.segment);
  let wrapper = found?.type === "workflow" ? found : undefined;
  if (!wrapper)
    wrapper = inlineWrapperStep("fixture", [
      { stepId: "s1", prompt: `child step ${fixture.child.length}` },
    ]);
  if (
    typeof wrapper.workflow !== "string" &&
    "steps" in wrapper.workflow &&
    !wrapper.workflow.steps?.length
  ) {
    wrapper.workflow.steps = [
      {
        prompt: `child step ${fixture.child.length}`,
        _runtime: { stepId: "s1" },
      },
    ];
    if (!parent.child)
      await writeTrustedRunFile(
        WorkflowPaths.runStatePath(fixture.stateRoot, parent),
        parentFile
      );
  }
  if (typeof wrapper.workflow === "string" && !wrapper.resolvedWorkflow) {
    wrapper.resolvedWorkflow = {
      definition: { steps: [{ prompt: `child step ${fixture.child.length}` }] },
      sourcePath: wrapper.workflow,
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    };
    if (!parent.child)
      await writeTrustedRunFile(
        WorkflowPaths.runStatePath(fixture.stateRoot, parent),
        parentFile
      );
  }
  const result = await writeJoinedChildRunFixture({
    ...fixture,
    wrapper,
    commands: fixture.commands,
    state: fixture.state,
    launchExtra: fixture.launchContext,
  });
  return { ...result, runFilePath: result.statePath };
}

/** Publish a hand-built test run using the current joined layout, including launch snapshots. */
export async function writeJoinedRunFileFixture(
  filePath: string,
  value: unknown,
  options?: Parameters<typeof writeTrustedRunFile>[2]
): Promise<void> {
  const file = value as Partial<WorkingFile>;
  const parsed = WorkflowPaths.parseTreeWorkingFileAddressFromPath(filePath);
  if (!parsed?.runRef || !parsed.childPath?.length) {
    await writeTrustedRunFile(filePath, file, options);
    return;
  }
  const rootPath = WorkflowPaths.rootRunFilePathForChildWorkingFile(filePath)!;
  let root: WorkingFile;
  try {
    root = JSON.parse(await fs.readFile(rootPath, "utf8")) as WorkingFile;
  } catch {
    root = { startedAt: 1, definitionRevision: 1, steps: [] };
  }
  let container: PromptFile = root;
  const levels: { wrapper: SubWorkflowStep; dir: string }[] = [];
  let dir = path.dirname(rootPath);
  for (const entry of parsed.childPath) {
    const final = parseChildRunSegment(entry.segment)?.pass !== undefined;
    let wrapper = (
      final
        ? container.finalStep
        : resolveChildSegmentStep(container.steps ?? [], entry.segment)
    ) as SubWorkflowStep | undefined;
    if (wrapper?.type !== "workflow") {
      const previous = final
        ? container.finalStep
        : resolveChildSegmentStep(container.steps ?? [], entry.segment);
      wrapper = {
        ...previous,
        type: "workflow",
        workflow: { steps: [] },
        _runtime: {
          ...previous?._runtime,
          stepId: previous?._runtime?.stepId ?? entry.segment,
        },
      };
      if (final) container.finalStep = wrapper;
      else if (previous)
        container.steps![container.steps!.indexOf(previous)] = wrapper;
      else (container.steps ??= []).push(wrapper);
    }
    dir = path.join(dir, "children", entry.segment, String(entry.attempt));
    levels.push({ wrapper, dir });
    if (typeof wrapper.workflow === "string") {
      wrapper.resolvedWorkflow ??= {
        definition: { steps: [] },
        sourcePath: wrapper.workflow,
        sourceHash: "a".repeat(64),
        loadedAt: 1,
      };
      container = wrapper.resolvedWorkflow.definition as PromptFile;
    } else {
      const projected = projectInlineDefinition(wrapper.workflow);
      wrapper.workflow = { ...projected, steps: projected.steps ?? [] };
      container = wrapper.workflow as PromptFile;
    }
  }
  Object.assign(container, {
    steps: file.steps ?? [],
    ...(file.finalStep ? { finalStep: file.finalStep } : {}),
    ...(file.parallelGroups?.length
      ? { parallelGroups: file.parallelGroups }
      : {}),
  });
  const recorder = new TimelineRecorder();
  const rootManifestPath = path.join(path.dirname(rootPath), "manifest.json");
  if (!(await fs.stat(rootManifestPath).catch(() => undefined)))
    await recorder.initializeRunAt(
      path.dirname(rootPath),
      parsed.workflowKey,
      1,
      1,
      EXECUTION_STATES.COMPLETED
    );
  const rootManifest = await recorder.readManifest(rootManifestPath);
  for (const [index, level] of levels.entries()) {
    const seed: ChildDefinitionSeed =
      typeof level.wrapper.workflow === "string"
        ? { source: "file", wrapper: level.wrapper, displayName: "child" }
        : { wrapper: level.wrapper, inherited: {}, displayName: "child" };
    const built = resolveChildLaunch(seed, {}, LIVE_SETTINGS_SOURCE);
    const launchContext = {
      ...(index === levels.length - 1 ? options?.launchContext : {}),
      definitionInputs: built.inputs,
    };
    const steps = (built.definition.steps ?? []).map((step, stepIndex) => ({
      ...step,
      _runtime: {
        ...step._runtime,
        ...(index === levels.length - 1
          ? file.steps?.[stepIndex]?._runtime
          : {}),
        stepId: step._runtime?.stepId,
      },
    }));
    const joinedFile: WorkingFile = {
      ...built.definition,
      ...(index === levels.length - 1 ? file : {}),
      steps,
      startedAt: file.startedAt ?? 1,
      definitionRevision: file.definitionRevision ?? 1,
    };
    const copy = path.join(level.dir, WorkflowPaths.WORKING_FILE_NAME);
    await writeTrustedRunFile(copy, joinedFile, { launchContext });
    await fs.rm(copy);
    if (
      index === levels.length - 1 ||
      !(await fs
        .stat(path.join(level.dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME))
        .catch(() => undefined))
    )
      await writeChildRunStateFile(
        path.join(level.dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME),
        childRunStateOf(joinedFile)
      );
    const manifestPath = path.join(level.dir, "manifest.json");
    const initialDefinition = buildChildDefinitionSnapshot("child", joinedFile);
    if (await fs.stat(manifestPath).catch(() => undefined))
      await recorder.updateManifest(manifestPath, (manifest) => ({
        ...manifest,
        launchContext,
        initialDefinition,
      }));
    else
      await recorder.initializeRunAt(
        level.dir,
        parsed.workflowKey,
        rootManifest.runId,
        1,
        file._runtime?.executionState ?? EXECUTION_STATES.COMPLETED,
        1,
        initialDefinition,
        launchContext
      );
  }
  await writeTrustedRunFile(rootPath, root);
}
