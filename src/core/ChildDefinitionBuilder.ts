import type {
  PromptFile,
  SubWorkflowStep,
  WorkflowStep,
  WorkingFile,
  WorkingFileRuntime,
} from "../types/CtrlYokeTypes";
import { INLINE_ID_FORMAT } from "../types/DashboardConstants";
import type {
  ChildDefinitionInputs,
  ChildRunState,
} from "../types/SubWorkflowTypes";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../types/SubWorkflowTypes";
import { wrapperBodyOf } from "./InlineProjection";
import type { WorkflowDefinitionSnapshot } from "../types/WorkflowTimelineTypes";
import {
  layerInlineRoot,
  resolveInlineChildWorktree,
} from "../utils/InlineSubWorkflowMaterializer";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../utils/PersistedSchemaGuard";
import { isolateDescendantWorktree } from "../utils/TestRunPlacement";
import { applyInlineIdentities, readInlineIdentities } from "./InlineIdentity";
import { normalizeInlineWorkflowDefinition } from "./InlineWorkflowNormalizer";
import { normalizeParallelGroupTopology } from "./ParallelGroupTopology";
import { withPositionalStepIds } from "./StepIdentity";
import {
  buildDefinitionSnapshot,
  stripViewOnlyWorkflowStepFields,
} from "./WorkflowStepSanitizer";

export const CHILD_DEFINITION_BUILDER_VERSION = 1;

/** A built child definition with the runtime keys its build records. */
export type BuiltChildDefinition = PromptFile & {
  _runtime?: Pick<WorkingFileRuntime, "settingsDefaultedKeys" | "cliVarNames">;
};

/** What one level's definition is built from, before any settings defaults. */
export type ChildDefinitionBaseInputs = Pick<
  ChildDefinitionInputs,
  "source" | "inherited" | "hostVars" | "displayName"
>;

/**
 * Build a child from its wrapper and a set of inputs, applying `inputs`'
 * settings defaults as given. No started child is built this way any more:
 * every one resolves through `resolveChildLevel` (`ChildDefinitionResolver.ts`)
 * against its root run's settings snapshot. Kept for the inline chain preview
 * (`InlineChainMaterializer`) until it moves onto the resolver.
 */
export function buildChildDefinition(
  wrapper: SubWorkflowStep,
  inputs: ChildDefinitionBaseInputs &
    Pick<ChildDefinitionInputs, "settingsDefaults">,
  options: { testIsolation?: boolean } = {}
): BuiltChildDefinition {
  return Object.assign(
    buildChildDefinitionBase(wrapper, inputs, options),
    inputs.settingsDefaults,
    {
      _runtime: {
        settingsDefaultedKeys: Object.keys(inputs.settingsDefaults),
        cliVarNames: Object.keys(inputs.hostVars),
      },
    }
  );
}

/**
 * One level's definition from its wrapper's current body, before settings
 * defaults: a file level from its snapshot body (with its own
 * `trustedExternalRoots` and the current workflow schema version), an inline
 * level layered over `inputs.inherited`; then host vars, the display name,
 * positional step ids, Test run isolation and the parallel topology. Throws
 * when the body is missing or does not match `inputs.source`, an inline level
 * has no inherited root, or its worktree preset does not resolve.
 */
export function buildChildDefinitionBase(
  wrapper: SubWorkflowStep,
  inputs: ChildDefinitionBaseInputs,
  options: { testIsolation?: boolean } = {}
): PromptFile {
  const body = wrapperBodyOf(wrapper);
  if (!body) throw new Error("File workflow has no recorded snapshot");
  const file = inputs.source === SUB_WORKFLOW_SOURCE_KINDS.FILE;
  if (file !== (body.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE))
    throw new Error("Child definition source does not match its wrapper");
  const identities = readInlineIdentities(body.body);
  const { promptFile } = normalizeInlineWorkflowDefinition(body.body, {
    fileSnapshot: file,
  });
  const normalized = applyInlineIdentities(promptFile, identities);
  let root: PromptFile;
  if (file && body.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE) {
    root = {
      ...normalized,
      // Snapshots omit the version after migration; a parsed file exposes
      // the current version to the loader, so restore that metadata here.
      schemaVersion:
        CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.WORKFLOW_DEFINITION],
      ...(body.body.trustedExternalRoots !== undefined
        ? {
            trustedExternalRoots: structuredClone(
              body.body.trustedExternalRoots
            ),
          }
        : {}),
      ...(Object.keys(inputs.hostVars).length
        ? { vars: { ...normalized.vars, ...inputs.hostVars } }
        : {}),
    };
  } else {
    if (!inputs.inherited)
      throw new Error("Inline child has no inherited root");
    root = resolveInlineChildWorktree(
      inputs.inherited,
      layerInlineRoot(inputs.inherited, normalized, inputs.hostVars)
    );
  }
  let definition = withPositionalStepIds({ ...root, name: inputs.displayName });
  if (options.testIsolation) definition = isolateDescendantWorktree(definition);
  if (definition.steps) {
    const topology = normalizeParallelGroupTopology({
      steps: definition.steps,
      parallelGroups: definition.parallelGroups,
    });
    definition = {
      ...definition,
      steps: topology.steps.map(stripViewOnlyWorkflowStepFields),
      ...(file &&
      definition.parallelGroups === undefined &&
      topology.parallelGroups.length === 0
        ? {}
        : { parallelGroups: topology.parallelGroups }),
    };
  }
  return definition;
}

/** Separate a child's execution state (its `run.json`) from a working file's definition. */
export function splitChildRun(
  file: WorkingFile,
  definitionHash: string,
  timelineRevision = 1
): ChildRunState {
  if (!file._runtime) throw new Error("Child run has no root runtime");
  const {
    schemaVersion: _schemaVersion,
    settingsDefaultedKeys: _settings,
    cliVarNames: _vars,
    ...runtime
  } = file._runtime;
  const stepRuntime: ChildRunState["stepRuntime"] = {};
  const frozenSteps: Record<string, WorkflowStep> = {};
  for (const step of file.steps ?? []) {
    const state = step._runtime;
    if (
      state?.stepId &&
      Object.keys(state).some((key) => key !== INLINE_ID_FORMAT.STEP_ID_KEY)
    )
      stepRuntime[state.stepId] = state;
    // A step that froze from a preset reference keeps its expansion (the
    // wrapper's definition still holds the reference).
    if (state?.stepId && state.presetLink !== undefined) {
      const { _runtime: _omitted, ...content } = step;
      void _omitted;
      frozenSteps[state.stepId] = content as WorkflowStep;
    }
  }
  return {
    schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.CHILD_RUN_STATE],
    startedAt: file.startedAt,
    runtime,
    stepRuntime,
    ...(Object.keys(frozenSteps).length > 0 ? { frozenSteps } : {}),
    ...(file.finalStep?._runtime
      ? { finalStepRuntime: file.finalStep._runtime }
      : {}),
    timelineRevision,
    definitionHash,
  };
}

/** Overlay execution state on a rebuilt definition. */
export function joinChildRun(
  definition: PromptFile,
  state: ChildRunState,
  definitionRevision: number
): WorkingFile {
  const recorded = (
    definition as PromptFile & { _runtime?: Partial<WorkingFileRuntime> }
  )._runtime;
  return {
    ...definition,
    startedAt: state.startedAt,
    definitionRevision,
    steps: definition.steps?.map((step) => {
      const id = step._runtime?.stepId;
      if (!id || !state.stepRuntime[id]) return step;
      // A step frozen from a preset reference keeps the content it started
      // with; the rebuilt `step` holds the preset's current expansion.
      const content = state.frozenSteps?.[id] ?? step;
      return { ...content, _runtime: state.stepRuntime[id] };
    }),
    ...(definition.finalStep && state.finalStepRuntime
      ? {
          finalStep: {
            ...definition.finalStep,
            _runtime: state.finalStepRuntime,
          },
        }
      : {}),
    _runtime: { ...state.runtime, ...recorded } as WorkingFileRuntime,
  };
}

/**
 * A joined child's `initialDefinition` (its manifest's launch snapshot): the
 * ordinary snapshot, with each step's (and the `finalStep`'s) stable id kept
 * as `_runtime.stepId`. A joined child's `run.json` keys its runtime by those
 * ids, so they are what lets an orphaned child (design §4.2), whose wrapper
 * no longer rebuilds, join its runtime onto this snapshot instead.
 */
export function buildChildDefinitionSnapshot(
  workflowName: string,
  file: Pick<WorkingFile, "steps" | "parallelGroups" | "finalStep" | "worktree">
): WorkflowDefinitionSnapshot {
  const steps = file.steps ?? [];
  const snapshot = buildDefinitionSnapshot(
    workflowName,
    steps,
    undefined,
    file.finalStep,
    file.worktree,
    file.parallelGroups
  );
  const ordered = normalizeParallelGroupTopology({
    steps,
    parallelGroups: file.parallelGroups,
  }).steps;
  const withId = <T extends { _runtime?: unknown }>(
    step: T,
    stepId: string | undefined
  ): T => (stepId ? { ...step, _runtime: { stepId } } : step);
  return {
    ...snapshot,
    steps: snapshot.steps.map((step, index) =>
      withId(step, ordered[index]?._runtime?.stepId)
    ),
    ...(snapshot.finalStep
      ? {
          finalStep: withId(
            snapshot.finalStep,
            file.finalStep?._runtime?.stepId
          ),
        }
      : {}),
  };
}

/**
 * The definition of an orphaned joined child (design §4.2): its launch
 * snapshot, as {@link buildChildDefinitionSnapshot} recorded it, ready for
 * {@link joinChildRun}. It holds what the launch executed (steps, groups,
 * `finalStep`, `worktree`), not the root settings the wrapper chain would
 * rebuild, and is only ever displayed.
 */
export function childDefinitionOfSnapshot(
  snapshot: WorkflowDefinitionSnapshot
): PromptFile {
  return {
    steps: structuredClone(snapshot.steps),
    ...(snapshot.parallelGroups
      ? { parallelGroups: structuredClone(snapshot.parallelGroups) }
      : {}),
    ...(snapshot.finalStep
      ? { finalStep: structuredClone(snapshot.finalStep) }
      : {}),
    ...(snapshot.worktree !== undefined
      ? { worktree: structuredClone(snapshot.worktree) }
      : {}),
  };
}
