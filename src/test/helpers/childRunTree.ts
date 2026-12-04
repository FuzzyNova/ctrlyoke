import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import {
  buildChildDefinitionSnapshot,
  joinChildRun,
  splitChildRun,
} from "../../core/ChildDefinitionBuilder";
import {
  buildChildLaunch,
  ChildRunStore,
  rebuildChildChain,
} from "../../core/orchestration/ChildRunStore";
import { withInlineDefinitionIdentities } from "../../core/InlineIdentity";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  isSubWorkflowStep,
  type PromptFile,
  type SubWorkflowStep,
  type WorkflowStep,
  type RunRef,
  type WorkflowKey,
  type WorkingFile,
} from "../../types/CtrlYokeTypes";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import {
  parseChildRunSegment,
  resolveChildSegmentStep,
} from "../../utils/ChildRunSelector";
import {
  EXECUTION_STATES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type {
  ChildRunAddress,
  ChildRunLaunchContext,
  ChildRunPath,
  ChildRunState,
} from "../../types/SubWorkflowTypes";
import {
  TIMELINE_EVENT_TYPES,
  type WorkflowRunManifest,
} from "../../types/WorkflowTimelineTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "./trustedRunFile";

export interface ChildRunFixture {
  stateRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  child: ChildRunPath;
  state?: ExecutionState;
  /** One recorded CLI output event per command, at queue step 0. */
  commands?: readonly string[];
  launchContext?: ChildRunLaunchContext;
  /** Write only the run file, like a synthetic tree that never ran. */
  runFileOnly?: boolean;
}

/**
 * Writes one child run the way the launcher publishes it: a trusted (anchored)
 * run file at its tree path, plus a manifest and timeline that name the root
 * key and the root's `runId`. The root run must already exist.
 */
export async function writeChildRunFixture(
  fixture: ChildRunFixture
): Promise<{ dir: string; runFilePath: string; manifestPath?: string }> {
  const { stateRoot, workflowKey, runRef, child } = fixture;
  const state = fixture.state ?? EXECUTION_STATES.COMPLETED;
  const runFilePath = WorkflowPaths.childRunFilePath(
    stateRoot,
    workflowKey,
    runRef,
    child
  );
  const dir = path.dirname(runFilePath);
  await writeTrustedRunFile(
    runFilePath,
    {
      steps: [{ prompt: `child step ${child.length}` }],
      startedAt: 100,
      definitionRevision: 1,
      _runtime: { currentIndex: 1, executionState: state },
    },
    { launchContext: fixture.launchContext }
  );
  if (fixture.runFileOnly) return { dir, runFilePath };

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
  return { dir, runFilePath, manifestPath };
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

type Obj = Record<string, unknown>;

async function readJson<T>(filePath: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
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

/** A step's `_runtime` reduced to its id, as the anchored definition holds it. */
function definitionStep(step: unknown): unknown {
  if (!step || typeof step !== "object") return step;
  const { _runtime: runtime, ...authored } = step as Obj;
  const stepId = (runtime as Obj | undefined)?.stepId;
  return typeof stepId === "string"
    ? { ...authored, _runtime: { stepId } }
    : authored;
}

function runtimeById(file: WorkingFile): Map<string, unknown> {
  const byId = new Map<string, unknown>();
  for (const step of file.steps ?? []) {
    const id = step._runtime?.stepId;
    if (id) byId.set(id, step._runtime);
  }
  return byId;
}

/**
 * The comparable parts of a child file (design §11, 15b): the definition with
 * each step's `_runtime` reduced to `stepId`, each step's `_runtime` by id, and
 * the root `_runtime`. `definitionRevision` (the join carries the root's),
 * `schemaVersion`, `_runtime.schemaVersion`, the launch record's own
 * `settingsDefaultedKeys`/`cliVarNames` (only where the record holds them)
 * and `name` are excluded. A run file never holds `name` (the lineage owns
 * it; core instructions), while the built definition carries the display
 * name the launch loaded it under.
 */
function comparable(
  file: WorkingFile,
  launch: ChildRunLaunchContext
): { definition: unknown; stepRuntime: unknown; runtime: unknown } {
  const {
    _runtime: runtime,
    schemaVersion: _schemaVersion,
    definitionRevision: _revision,
    name: _name,
    steps,
    finalStep,
    ...root
  } = file as WorkingFile & { schemaVersion?: unknown };
  void _schemaVersion;
  void _revision;
  void _name;
  const inputs = launch.definitionInputs!;
  const {
    schemaVersion: _runtimeSchema,
    settingsDefaultedKeys,
    cliVarNames,
    ...restRuntime
  } = (runtime ?? {}) as Obj;
  void _runtimeSchema;
  const recordedSettings = Object.keys(inputs.settingsDefaults).length > 0;
  const recordedVars = Object.keys(inputs.hostVars).length > 0;
  const { _runtime: _finalRuntime, ...finalDefinition } = (finalStep ??
    {}) as Obj;
  void _finalRuntime;
  return {
    definition: {
      ...root,
      ...(steps ? { steps: steps.map(definitionStep) } : {}),
      ...(finalStep ? { finalStep: finalDefinition } : {}),
    },
    stepRuntime: [...runtimeById(file).entries()].sort(([a], [b]) =>
      a.localeCompare(b)
    ),
    runtime: {
      ...restRuntime,
      ...(recordedSettings ? {} : { settingsDefaultedKeys }),
      ...(recordedVars ? {} : { cliVarNames }),
      finalStepRuntime: (finalStep as Obj | undefined)?._runtime,
    },
  };
}

/**
 * Whether a child's wrapper chain breaks because a wrapper left its parent
 * (removed, or replaced by a non-inline step): the one way a joined child
 * legitimately stops rebuilding (design §4.2).
 */
function wrapperLeftParent(
  rootFile: WorkingFile,
  address: ChildRunAddress,
  launches: readonly ChildRunLaunchContext[]
): boolean {
  let container: PromptFile = rootFile;
  for (let depth = 0; depth < address.child.length; depth++) {
    const levels = rebuildChildChain(
      rootFile,
      childAddressOf(address, address.child.slice(0, depth + 1)),
      launches.slice(0, depth + 1)
    );
    if (levels) {
      container = levels[depth].definition;
      continue;
    }
    const segment = address.child[depth].segment;
    let wrapper;
    try {
      wrapper =
        parseChildRunSegment(segment)?.pass !== undefined
          ? container.finalStep
          : resolveChildSegmentStep(container.steps ?? [], segment);
    } catch {
      return false;
    }
    return (
      !wrapper ||
      !isSubWorkflowStep(wrapper) ||
      typeof wrapper.workflow === "string"
    );
  }
  return false;
}

/**
 * Shadow equality (design §11, 15b): every joined child under `dir` (a child
 * whose launch context has `definitionInputs`) rebuilds, from its root run
 * file's wrapper, its launch record and its `run.json`, to exactly the
 * self-contained copy the engine wrote. Run it after a scenario, before its
 * workspace is removed.
 */
export async function assertChildJoinMatchesLegacy(dir: string): Promise<{
  checked: number;
}> {
  let checked = 0;
  // User-mode run storage for `dir` lives under the state home, not in it.
  const runsRoots = new Set(await findRunsRoots(dir));
  try {
    runsRoots.add(WorkflowPaths.runsRoot(dir));
  } catch {
    // Not a workspace run storage can be resolved for.
  }
  for (const runsRoot of runsRoots) {
    for (const lineage of await fs.readdir(runsRoot).catch(() => [])) {
      const lineageDir = path.join(runsRoot, lineage);
      for (const runRef of await fs.readdir(lineageDir).catch(() => [])) {
        if (!runRef.startsWith("run-")) continue;
        const runDir = path.join(lineageDir, runRef);
        const rootFile = await readJson<WorkingFile>(
          path.join(runDir, WorkflowPaths.WORKING_FILE_NAME)
        );
        if (!rootFile) continue;
        const parsedRoot = WorkflowPaths.parseWorkingFileAddressFromPath(
          path.join(runDir, WorkflowPaths.WORKING_FILE_NAME)
        );
        if (!parsedRoot?.runRef) continue;
        const rootAddress = {
          workflowKey: parsedRoot.workflowKey,
          runRef: parsedRoot.runRef,
        };
        const launchesByDir = new Map<string, ChildRunLaunchContext>();
        for await (const child of WorkflowPaths.listChildRunDirs(runDir)) {
          const manifest = await readJson<WorkflowRunManifest>(
            path.join(child.dir, "manifest.json")
          );
          if (manifest?.launchContext)
            launchesByDir.set(child.dir, manifest.launchContext);
          if (!manifest?.launchContext?.definitionInputs) continue;
          const copy = await readJson<WorkingFile>(
            path.join(child.dir, WorkflowPaths.WORKING_FILE_NAME)
          );
          const state = await readJson<ChildRunState>(
            path.join(child.dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME)
          );
          const label = `${lineage}/${runRef}/${child.path
            .map((entry) => `${entry.segment}/${entry.attempt}`)
            .join("/")}`;
          assert.ok(state, `${label}: the joined child has its run.json`);
          // Each level's launch record, outermost first.
          const launches: ChildRunLaunchContext[] = [];
          let levelDir = runDir;
          for (const entry of child.path) {
            levelDir = path.join(
              levelDir,
              "children",
              entry.segment,
              String(entry.attempt)
            );
            const launch = launchesByDir.get(levelDir);
            if (launch) launches.push(launch);
          }
          const address = childAddressOf(rootAddress, child.path);
          const levels = rebuildChildChain(rootFile, address, launches);
          if (!levels) {
            // Orphaned (design §4.2): its wrapper is gone or no longer inline.
            // A stopped parent may replace a started, non-terminal wrapper, so
            // ctrlyoke's own guards can produce one; it is read-only. Any other
            // child that does not rebuild is a bug.
            assert.ok(
              wrapperLeftParent(rootFile, address, launches),
              `${label}: the child does not rebuild from its parent run, though its wrapper is still there`
            );
            continue;
          }
          assert.ok(copy, `${label}: the joined child has its copy`);
          const joined = joinChildRun(
            levels[levels.length - 1].definition,
            state,
            rootFile.definitionRevision ?? 1
          );
          const launch = manifest.launchContext;
          assert.deepStrictEqual(
            comparable(joined, launch),
            comparable(copy, launch),
            `${label}: the join differs from the self-contained copy`
          );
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
): SubWorkflowStep {
  return {
    type: "workflow",
    workflow: {
      steps: body.map((entry) =>
        "prompt" in entry
          ? ({
              prompt: entry.prompt,
              _runtime: { stepId: entry.stepId },
            } as WorkflowStep)
          : entry
      ),
    },
    _runtime: { stepId, ...runtime },
  } as SubWorkflowStep;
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
  const copyPath = WorkflowPaths.childRunFilePath(
    stateRoot,
    workflowKey,
    runRef,
    child
  );
  const dir = path.dirname(copyPath);
  const statePath = path.join(dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME);
  const { inputs, definition } = buildChildLaunch(
    {
      wrapper: {
        ...fixture.wrapper,
        workflow: withInlineDefinitionIdentities(fixture.wrapper.workflow),
      },
      inherited: {},
      displayName: `child ${child.length}`,
    },
    {},
    () => ({})
  );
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
    } as WorkflowStep;
  });
  const file: WorkingFile = {
    ...definition,
    startedAt: 100,
    definitionRevision: 1,
    steps,
    _runtime: { currentIndex, executionState: state },
  };
  // The anchor vouches for the launch record; the file it was written
  // beside is then removed, so the child holds only what 17b leaves.
  await writeTrustedRunFile(copyPath, file, { launchContext });
  await fs.rm(copyPath);
  const followUps = new Set(fixture.followUpStepIds ?? []);
  const timelineRevision = followUps.size > 0 ? 2 : 1;
  await ChildRunStore.writeState(
    stateRoot,
    childAddressOf({ workflowKey, runRef }, child) as ChildRunAddress,
    splitChildRun(file, inputs.builtDefinitionHash, timelineRevision)
  );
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

/** Asserts a child directory holds no `workflow.ctrlyoke.json`. */
export async function assertNoDerivedCopy(dir: string): Promise<void> {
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
}): Promise<{ runFilePath: string; manifestPath: string }> {
  const { stateRoot, workflowKey, runRef, steps } = options;
  const state = options.state ?? EXECUTION_STATES.COMPLETED;
  const runFilePath = WorkflowPaths.runFilePath(stateRoot, workflowKey, runRef);
  await writeTrustedRunFile(runFilePath, {
    steps,
    startedAt: 1,
    definitionRevision: 1,
    _runtime: { currentIndex: steps.length, executionState: state },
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
  const rootFile = JSON.parse(
    await fs.readFile(runFilePath, "utf8")
  ) as WorkingFile;
  const steps = [...(rootFile.steps ?? [])];
  steps[index] = {
    type: "workflow",
    workflow: "other.ctrlyoke.json",
    _runtime: steps[index]._runtime,
  } as WorkflowStep;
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
