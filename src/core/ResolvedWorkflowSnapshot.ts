/**
 * The `resolvedWorkflow` snapshot of a file child: the definition its parent
 * run read from the file, stored on the wrapper step in the run file.
 *
 * A snapshot is written by ctrlyoke only. A client (the dashboard's step
 * editor, a text edit, an undo payload) sends whole steps back, and it must
 * neither choose the definition a file child runs under the file's trust
 * identity nor lose the one on disk. Every write that takes a step or body from
 * a client therefore drops whatever snapshot it supplied and **carries** the
 * recorded one onto the new step, by stable id, while the step still names the
 * same file. See `dev/backlog/SUB_WORKFLOW_CHILD_RUNS_PHASE5_DESIGN.md` §2.6.
 *
 * Node-free on purpose: nothing here reads a file or the platform.
 */
import type {
  PromptFile,
  ResolvedWorkflowDefinition,
  WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  INLINE_ID_FORMAT,
  PROMPT_PROPERTIES,
  STEP_TYPES,
} from "../types/DashboardConstants";
import { isRecord } from "../utils/JsonTypeGuards";
import { withInlineDefinitionIdentities } from "./InlineIdentity";
import { buildAuthoredWorkflow } from "./WorkflowStepSanitizer";

type Obj = Record<string, unknown>;

/**
 * A parsed workflow file as a snapshot's `definition`: the inline-body (queue)
 * form, whatever format the file was in. `buildAuthoredWorkflow` is the Save
 * conversion (allow-listed fields, parallel groups folded back into `parallel:`
 * items, nested inline bodies reduced to authored content); the file's
 * `schemaVersion` is dropped because the parse already migrated it to the
 * current format; stable inline ids (`p<n>`, `p<n>.<m>`, `inline-<k>`) are
 * filled at every depth. The file's trusted external roots are kept: an inline
 * body may not have them, a file may.
 */
export function snapshotDefinitionOf(
  parsed: Pick<PromptFile, "name"> & Partial<PromptFile>
): ResolvedWorkflowDefinition {
  const authored = buildAuthoredWorkflow(
    parsed as Record<string, unknown>,
    parsed.name
  );
  delete authored.schemaVersion;
  // The Save conversion returns queue items; even an empty file records a queue.
  return withInlineDefinitionIdentities({
    ...authored,
    ...(parsed.parallelGroups?.length === 0 ? { parallelGroups: [] } : {}),
    steps: Array.isArray(authored.steps) ? authored.steps : [],
  });
}

/** The recorded snapshot on `step`, when it is a file wrapper naming `workflow`. */
function snapshotFor(previous: Obj | undefined, workflow: string): unknown {
  if (
    !previous ||
    previous[PROMPT_PROPERTIES.STEP_TYPE] !== STEP_TYPES.WORKFLOW ||
    previous[PROMPT_PROPERTIES.WORKFLOW_REF] !== workflow
  ) {
    return undefined;
  }
  const snapshot = previous[PROMPT_PROPERTIES.RESOLVED_WORKFLOW];
  return isRecord(snapshot) ? snapshot : undefined;
}

function stableIdOf(step: unknown): string | undefined {
  if (!isRecord(step)) return undefined;
  const runtime = step[PROMPT_PROPERTIES.RUNTIME];
  const id = isRecord(runtime) ? runtime[INLINE_ID_FORMAT.STEP_ID_KEY] : null;
  return typeof id === "string" ? id : undefined;
}

/** `step` with any client-supplied snapshot dropped and `previous`'s carried over. */
function carryStep(
  previousObject: object | undefined,
  stepObject: object
): object {
  const previous = previousObject as Obj | undefined;
  const step = stepObject as Obj;
  if (step[PROMPT_PROPERTIES.STEP_TYPE] !== STEP_TYPES.WORKFLOW) {
    if (!(PROMPT_PROPERTIES.RESOLVED_WORKFLOW in step)) return step;
    const { [PROMPT_PROPERTIES.RESOLVED_WORKFLOW]: _supplied, ...rest } = step;
    return rest;
  }
  const hasSupplied = PROMPT_PROPERTIES.RESOLVED_WORKFLOW in step;
  const { [PROMPT_PROPERTIES.RESOLVED_WORKFLOW]: _supplied, ...rest } = step;
  const workflow = rest[PROMPT_PROPERTIES.WORKFLOW_REF];
  if (typeof workflow === "string") {
    const carried = snapshotFor(previous, workflow);
    if (carried !== undefined) {
      return { ...rest, [PROMPT_PROPERTIES.RESOLVED_WORKFLOW]: carried };
    }
    return hasSupplied ? rest : step;
  }
  if (!isRecord(workflow)) return hasSupplied ? rest : step;
  const previousBody =
    previous && isRecord(previous[PROMPT_PROPERTIES.WORKFLOW_REF])
      ? (previous[PROMPT_PROPERTIES.WORKFLOW_REF] as Obj)
      : undefined;
  const carriedBody = carryDefinition(previousBody, workflow);
  if (carriedBody === workflow) return hasSupplied ? rest : step;
  return { ...rest, [PROMPT_PROPERTIES.WORKFLOW_REF]: carriedBody };
}

/** A parallel item's members, or null for a plain step. */
function membersOf(item: unknown): unknown[] | null {
  if (!isRecord(item)) return null;
  const members = item[PROMPT_PROPERTIES.PARALLEL];
  return Array.isArray(members) ? members : null;
}

/** `previous`'s queue steps and members by stable id. */
function stepsById(body: Obj | undefined): Map<string, Obj> {
  const byId = new Map<string, Obj>();
  const items = body?.[PROMPT_PROPERTIES.STEPS];
  if (!Array.isArray(items)) return byId;
  for (const item of items) {
    for (const step of membersOf(item) ?? [item]) {
      const id = stableIdOf(step);
      if (id !== undefined && isRecord(step)) byId.set(id, step);
    }
  }
  return byId;
}

function carryDefinition(previous: Obj | undefined, body: Obj): Obj {
  const isQueue =
    PROMPT_PROPERTIES.STEPS in body || PROMPT_PROPERTIES.FINAL_STEP in body;
  // A single-step shorthand has no ids; it matches its predecessor as a whole.
  if (!isQueue) return carryStep(previous, body) as Obj;
  const previousSteps = stepsById(previous);
  const carry = (step: unknown): unknown => {
    if (!isRecord(step)) return step;
    const id = stableIdOf(step);
    return carryStep(
      id === undefined ? undefined : previousSteps.get(id),
      step
    );
  };
  let changed = false;
  const items = body[PROMPT_PROPERTIES.STEPS];
  const carriedItems = Array.isArray(items)
    ? items.map((item) => {
        const members = membersOf(item);
        let next: unknown;
        if (members) {
          const carried = members.map(carry);
          next = carried.every((member, i) => member === members[i])
            ? item
            : { ...(item as Obj), [PROMPT_PROPERTIES.PARALLEL]: carried };
        } else {
          next = carry(item);
        }
        changed ||= next !== item;
        return next;
      })
    : items;
  const finalStep = body[PROMPT_PROPERTIES.FINAL_STEP];
  const previousFinal = previous?.[PROMPT_PROPERTIES.FINAL_STEP];
  const carriedFinal = isRecord(finalStep)
    ? carryStep(isRecord(previousFinal) ? previousFinal : undefined, finalStep)
    : finalStep;
  changed ||= carriedFinal !== finalStep;
  if (!changed) return body;
  return {
    ...body,
    ...(items === undefined ? {} : { [PROMPT_PROPERTIES.STEPS]: carriedItems }),
    ...(finalStep === undefined
      ? {}
      : { [PROMPT_PROPERTIES.FINAL_STEP]: carriedFinal }),
  };
}

/**
 * `next`, a step taken from a client, without any `resolvedWorkflow` it
 * supplied (at any depth of its inline body) and with `previous`'s recorded
 * snapshot carried onto it when it still names the same file. A snapshot of a
 * wrapper inside an inline body is matched by that wrapper's stable id.
 *
 * @param previous The step being replaced; absent for a brand-new step.
 */
export function carryResolvedWorkflow<T extends WorkflowStep>(
  previous: WorkflowStep | undefined,
  next: T
): T {
  return carryStep(previous, next) as T;
}

/**
 * `newBody`, an inline body taken from a client, with every file wrapper's
 * snapshot dropped and then carried from `oldBody`'s wrapper of the same
 * stable id, when both name the same file. Only the shown level and the inline
 * bodies below it are walked: a recorded snapshot is kept as it stands.
 */
export function carryResolvedWorkflows<T>(oldBody: unknown, newBody: T): T {
  if (!isRecord(newBody)) return newBody;
  return carryDefinition(isRecord(oldBody) ? oldBody : undefined, newBody) as T;
}
