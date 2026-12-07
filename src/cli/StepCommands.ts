import { ChildRunStore } from "../core/orchestration/ChildRunStore";
import type { RunAddress } from "../types/SubWorkflowTypes";
import { formatChildRunSelector } from "../utils/ChildRunSelector";
import { parseCliPromptFile } from "./CliPromptFile";
import { resolveCliFileArgument } from "./CliFileArgument";
import {
  RunContinuationService,
  assertEditKeepsStepText,
} from "../core/orchestration/RunContinuationService";
import { WorkflowLineageRepository } from "../core/orchestration/WorkflowLineageRepository";
import { OutputHistoryManager } from "../core/orchestration/OutputHistoryManager";
import type {
  RunRef,
  RunnerHostIdentity,
  WorkflowKey,
  WorkflowStep,
} from "../types/CtrlYokeTypes";
import { isScriptStep } from "../types/CtrlYokeTypes";
import {
  RUN_DEFINITION_DECISIONS,
  RUN_CONTINUATION_ACTIONS,
  RUNNER_IDS,
  type RunDefinitionDecision,
} from "../types/DashboardConstants";
import { WorkingFileManager } from "../core/WorkingFileManager";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import {
  resolveCliWorkflowKey,
  resolveCliChildRun,
  resolveCliRunRefAtLineage,
  parseCliStepIndex,
  type CliRunSummaryProvider,
} from "./CliRunSelector";
import type {
  StepDefinitionReviewOptions,
  StepEditOptions,
  StepRemoveOptions,
  StepReorderOptions,
} from "./StepCommandDefinitions";

const CLI_STEP_MUTATION_JSON_SCHEMA_VERSION = 1 as const;

const STEP_MUTATION_OPERATIONS = {
  EDIT: "edit",
  REMOVE: "remove",
  REORDER: "reorder",
} as const;

export interface StepCommandIo {
  writeOut(message: string): void;
  writeErr?(message: string): void;
}

export interface StepCommandContext {
  workspaceRoot: string;
  outputHistoryManager: CliRunSummaryProvider;
  lineageRepository: WorkflowLineageRepository;
  observer: RunnerHostIdentity;
  parseStepFile(file: string): Promise<WorkflowStep[]>;
}

interface StepMutationJsonResult {
  child?: string;
  schemaVersion: typeof CLI_STEP_MUTATION_JSON_SCHEMA_VERSION;
  success: true;
  operation: (typeof STEP_MUTATION_OPERATIONS)[keyof typeof STEP_MUTATION_OPERATIONS];
  workflowKey: WorkflowKey;
  runRef: RunRef;
  definitionRevision: number;
  descriptorRevision: number;
  stepCount: number;
  index?: number;
  order?: number[];
}

export async function editStepCommand(
  file: string | undefined,
  options: StepEditOptions,
  context: StepCommandContext,
  io: StepCommandIo
): Promise<void> {
  const index = parseStepIndex(options.index);
  const change = await parseStepChange(file, options.prompt, context);
  assertEditKeepsStepText(change, "step edit");
  const target = await resolveEditTarget(
    options.workflow,
    options.run,
    context,
    io,
    options.child
  );
  if (options.prompt !== undefined) {
    const workingFile = target.address.child
      ? await ChildRunStore.readRunFile(context.workspaceRoot, target.address)
      : await WorkingFileManager.readWorkingFileFromDisk(
          WorkflowPaths.runStatePath(context.workspaceRoot, target.address)
        );
    const step = workingFile.steps?.[index];
    if (step && isScriptStep(step)) {
      throw new Error(
        `step ${index} is a script step; --prompt only edits prompt steps. Pass a one-step file to change a script step or its type`
      );
    }
  }
  const edited = await RunContinuationService.editStepAtRun(
    context.workspaceRoot,
    target.address,
    index,
    change,
    target.definitionRevision,
    context.lineageRepository,
    target.allowInterruptedRun
  );

  writeMutationResult(
    io,
    options.json === true,
    {
      schemaVersion: CLI_STEP_MUTATION_JSON_SCHEMA_VERSION,
      success: true,
      ...(target.address.child
        ? { child: formatChildRunSelector(target.address.child) }
        : {}),
      operation: STEP_MUTATION_OPERATIONS.EDIT,
      workflowKey: target.workflowKey,
      runRef: target.runRef,
      definitionRevision: edited.definitionRevision,
      descriptorRevision: edited.descriptorRevision,
      stepCount: edited.workingFile.steps?.length ?? 0,
      index,
    },
    `Edited step ${index} in ${target.workflowKey}/${target.runRef} (definition revision ${edited.definitionRevision}).`
  );
}

export async function removeStepCommand(
  options: StepRemoveOptions,
  context: StepCommandContext,
  io: StepCommandIo
): Promise<void> {
  const index = parseStepIndex(options.index);
  const target = await resolveEditTarget(
    options.workflow,
    options.run,
    context,
    io,
    options.child
  );
  const removed = await RunContinuationService.removeStepsAtRun(
    context.workspaceRoot,
    target.address,
    [index],
    target.definitionRevision,
    context.lineageRepository,
    target.allowInterruptedRun
  );

  writeMutationResult(
    io,
    options.json === true,
    {
      schemaVersion: CLI_STEP_MUTATION_JSON_SCHEMA_VERSION,
      success: true,
      ...(target.address.child
        ? { child: formatChildRunSelector(target.address.child) }
        : {}),
      operation: STEP_MUTATION_OPERATIONS.REMOVE,
      workflowKey: target.workflowKey,
      runRef: target.runRef,
      definitionRevision: removed.definitionRevision,
      descriptorRevision: removed.descriptorRevision,
      stepCount: removed.workingFile.steps?.length ?? 0,
      index,
    },
    `Removed step ${index} from ${target.workflowKey}/${target.runRef} (definition revision ${removed.definitionRevision}).`
  );
  if (removed.warning) io.writeErr?.(removed.warning);
}

export async function reorderStepsCommand(
  options: StepReorderOptions,
  context: StepCommandContext,
  io: StepCommandIo
): Promise<void> {
  const order = parseStepOrder(options.order);
  const target = await resolveEditTarget(
    options.workflow,
    options.run,
    context,
    io,
    options.child
  );
  const reordered = await RunContinuationService.reorderStepsAtRun(
    context.workspaceRoot,
    target.address,
    order,
    target.definitionRevision,
    context.lineageRepository,
    undefined,
    target.allowInterruptedRun
  );

  writeMutationResult(
    io,
    options.json === true,
    {
      schemaVersion: CLI_STEP_MUTATION_JSON_SCHEMA_VERSION,
      success: true,
      ...(target.address.child
        ? { child: formatChildRunSelector(target.address.child) }
        : {}),
      operation: STEP_MUTATION_OPERATIONS.REORDER,
      workflowKey: target.workflowKey,
      runRef: target.runRef,
      definitionRevision: reordered.definitionRevision,
      descriptorRevision: reordered.descriptorRevision,
      stepCount: reordered.workingFile.steps?.length ?? 0,
      order,
    },
    `Reordered pending steps in ${target.workflowKey}/${target.runRef} (definition revision ${reordered.definitionRevision}).`
  );
  if (reordered.warning) io.writeErr?.(reordered.warning);
}

interface DefinitionReviewJsonResult {
  schemaVersion: typeof CLI_STEP_MUTATION_JSON_SCHEMA_VERSION;
  success: true;
  operation: RunDefinitionDecision;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** False when the definition had no change made outside ctrlyoke. */
  changed: boolean;
}

/**
 * Answers a run definition changed outside ctrlyoke: `accept` trusts it as it
 * is, `restore` puts back the definition ctrlyoke last wrote. Until one of
 * these runs, every run and edit of that run is refused.
 */
export async function reviewRunDefinitionCommand(
  decision: RunDefinitionDecision,
  options: StepDefinitionReviewOptions,
  context: StepCommandContext,
  io: StepCommandIo
): Promise<void> {
  const workflowKey = await resolveCliWorkflowKey(
    context.workspaceRoot,
    context.lineageRepository,
    options.workflow,
    io.writeErr ?? ((message) => console.error(message))
  );
  const runRef = await resolveCliRunRefAtLineage(
    context.workspaceRoot,
    context.outputHistoryManager,
    workflowKey,
    options.run,
    "--run"
  );
  const changed = await WorkingFileManager.resolveDefinitionChange(
    WorkflowPaths.runFilePath(context.workspaceRoot, workflowKey, runRef),
    decision
  );
  const result: DefinitionReviewJsonResult = {
    schemaVersion: CLI_STEP_MUTATION_JSON_SCHEMA_VERSION,
    success: true,
    operation: decision,
    workflowKey,
    runRef,
    changed,
  };
  const target = `${workflowKey}/${runRef}`;
  io.writeOut(
    options.json === true
      ? JSON.stringify(result)
      : !changed
        ? `${target} has no definition changes made outside ctrlyoke.`
        : decision === RUN_DEFINITION_DECISIONS.ACCEPT
          ? `Accepted the outside change to ${target}; it can run and be edited again.`
          : `Restored the definition ctrlyoke last wrote to ${target}.`
  );
}

async function resolveEditTarget(
  workflow: string,
  selector: string,
  context: StepCommandContext,
  io: StepCommandIo,
  child?: string
): Promise<{
  address: RunAddress;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  definitionRevision: number;
  allowInterruptedRun: boolean;
}> {
  const workflowKey = await resolveCliWorkflowKey(
    context.workspaceRoot,
    context.lineageRepository,
    workflow,
    io.writeErr ?? ((message) => console.error(message))
  );
  const runRef = await resolveCliRunRefAtLineage(
    context.workspaceRoot,
    context.outputHistoryManager,
    workflowKey,
    selector,
    "--run"
  );
  const address = await resolveCliChildRun(
    context.workspaceRoot,
    { workflowKey, runRef },
    child
  );
  const target = await RunContinuationService.validateContinuationTarget(
    context.workspaceRoot,
    address,
    context.lineageRepository,
    RUN_CONTINUATION_ACTIONS.EDIT,
    true,
    context.observer
  );
  return { workflowKey, runRef, address, ...target };
}

async function parseStepChange(
  file: string | undefined,
  prompt: string | undefined,
  context: StepCommandContext
): Promise<{ updates: Partial<WorkflowStep> }> {
  if (file !== undefined && prompt !== undefined) {
    throw new Error("--prompt cannot be used together with a file argument");
  }
  if (prompt !== undefined) {
    return { updates: { prompt } };
  }
  if (file === undefined) {
    throw new Error("Provide a file argument or --prompt <text>");
  }

  const steps = await context.parseStepFile(resolveCliFileArgument(file));
  if (steps.length !== 1) {
    throw new Error("Edit source must contain exactly one workflow step");
  }
  return { updates: steps[0] };
}

function parseStepIndex(value: string): number {
  return parseCliStepIndex(value);
}

function parseStepOrder(value: string): number[] {
  const parts = value.split(",").map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => !/^\d+$/.test(part))) {
    throw new Error(
      `Invalid step order "${value}"; expected comma-separated non-negative integers`
    );
  }
  return parts.map((part) => parseStepIndex(part));
}

function writeMutationResult(
  io: StepCommandIo,
  json: boolean,
  result: StepMutationJsonResult,
  message: string
): void {
  io.writeOut(json ? JSON.stringify(result) : message);
}

/** Build the default Node-only context used by the standalone CLI. */
export function createStepCommandContext(
  workspaceRoot: string,
  observer: RunnerHostIdentity = {
    runner: RUNNER_IDS.CLI,
    hostInstanceId: "cli-step-command",
    pid: process.pid,
  }
): StepCommandContext {
  return {
    workspaceRoot,
    outputHistoryManager: new OutputHistoryManager(workspaceRoot),
    lineageRepository: new WorkflowLineageRepository(),
    observer,
    parseStepFile: async (file) => {
      const parsed = await parseCliPromptFile(file);
      return parsed.steps ?? [];
    },
  };
}
