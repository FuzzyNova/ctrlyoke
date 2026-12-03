import type {
  PromptFile,
  SubWorkflowStep,
  WorkingFile,
  WorkingFileRuntime,
} from "../types/CtrlYokeTypes";
import { INLINE_ID_FORMAT } from "../types/DashboardConstants";
import type {
  ChildDefinitionInputs,
  ChildRunState,
} from "../types/SubWorkflowTypes";
import { layerInlineRoot } from "../utils/InlineSubWorkflowMaterializer";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../utils/PersistedSchemaGuard";
import { isolateDescendantWorktree } from "../utils/TestRunPlacement";
import { applyInlineIdentities, readInlineIdentities } from "./InlineIdentity";
import { normalizeInlineWorkflowDefinition } from "./InlineWorkflowNormalizer";
import { normalizeParallelGroupTopology } from "./ParallelGroupTopology";
import { withPositionalStepIds } from "./StepIdentity";
import { stripViewOnlyWorkflowStepFields } from "./WorkflowStepSanitizer";

export const CHILD_DEFINITION_BUILDER_VERSION = 1;

/** Build a child solely from its persisted wrapper and launch inputs. */
export function buildChildDefinition(
  wrapper: SubWorkflowStep,
  inputs: ChildDefinitionInputs,
  options: { testIsolation?: boolean } = {}
): PromptFile {
  if (typeof wrapper.workflow === "string")
    throw new Error("Expected an inline workflow");
  const identities = readInlineIdentities(wrapper.workflow);
  const { promptFile } = normalizeInlineWorkflowDefinition(wrapper.workflow);
  let definition = withPositionalStepIds({
    ...layerInlineRoot(
      inputs.inherited,
      applyInlineIdentities(promptFile, identities),
      inputs.hostVars
    ),
    name: inputs.displayName,
  });
  if (options.testIsolation) definition = isolateDescendantWorktree(definition);
  if (definition.steps) {
    const topology = normalizeParallelGroupTopology({
      steps: definition.steps,
      parallelGroups: definition.parallelGroups,
    });
    definition = {
      ...definition,
      steps: topology.steps.map(stripViewOnlyWorkflowStepFields),
      parallelGroups: topology.parallelGroups,
    };
  }
  return Object.assign(definition, inputs.settingsDefaults, {
    _runtime: {
      settingsDefaultedKeys: Object.keys(inputs.settingsDefaults),
      cliVarNames: Object.keys(inputs.hostVars),
    },
  });
}

/** Separate execution state from a self-contained child run. */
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
  for (const step of file.steps ?? []) {
    const state = step._runtime;
    if (
      state?.stepId &&
      Object.keys(state).some((key) => key !== INLINE_ID_FORMAT.STEP_ID_KEY)
    )
      stepRuntime[state.stepId] = state;
  }
  return {
    schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.CHILD_RUN_STATE],
    startedAt: file.startedAt,
    runtime,
    stepRuntime,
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
      return id && state.stepRuntime[id]
        ? { ...step, _runtime: state.stepRuntime[id] }
        : step;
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
