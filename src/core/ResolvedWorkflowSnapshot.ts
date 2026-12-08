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
 * same file. See `dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE5_DESIGN.md` §2.6.
 *
 * Node-free on purpose: nothing here reads a file or the platform.
 */
import type {
  AuthoredInlineWorkflowDefinition,
  InlinePath,
  ResolvedWorkflowSnapshot,
  SubWorkflowStep,
  PromptFile,
  ResolvedWorkflowDefinition,
  WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  PROMPT_PROPERTIES,
  STEP_KEY_FORMAT,
  STEP_TYPES,
} from "../types/DashboardConstants";
import { isMultiStepInlineDefinition } from "../types/CtrlYokeTypes";
import { withInlineDefinitionIdentities } from "./InlineIdentity";
import { buildAuthoredWorkflow } from "./WorkflowStepSanitizer";
import { stableStringify } from "../utils/StableJson";
import { expandStepPresetReferences } from "../types/StepPresetLinks";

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
  const authored = buildAuthoredWorkflow({ ...parsed }, parsed.name);
  delete authored.schemaVersion;
  // The Save conversion returns queue items; even an empty file records a queue.
  // It also writes linked steps back as references, which the in-memory
  // snapshot holds expanded against the file's own map, as a read would.
  return expandStepPresetReferences(
    withInlineDefinitionIdentities({
      ...authored,
      ...(parsed.parallelGroups?.length === 0 ? { parallelGroups: [] } : {}),
      steps: Array.isArray(authored.steps) ? authored.steps : [],
    })
  );
}

/** In-process provenance only: JSON payloads cannot supply this capability. */
const serverBuiltSnapshots = new WeakSet<ResolvedWorkflowSnapshot>();
/** Sanitized bodies retain their carry through subsequent in-process writes. */
const serverBuiltDefinitions = new WeakSet<AuthoredInlineWorkflowDefinition>();

/**
 * Carry a server-built replacement after the caller has validated its authored
 * input. Only snapshots enclosing the edited body may keep their new body;
 * their envelope still comes from the recorded snapshot. Other snapshots use
 * the ordinary client carry. Subsequent persistence carries keep this provenance.
 */
export function carryEditedWorkflow(
  previous: WorkflowStep,
  next: SubWorkflowStep,
  editedPath: InlinePath,
  options: { readonly retainedIds?: ReadonlySet<string> } = {}
): SubWorkflowStep {
  return carryStep(previous, next, editedPath, options.retainedIds);
}

/** `step` with any client-supplied snapshot dropped and `previous`'s carried over. */
function carryStep<T extends WorkflowStep>(
  previous: WorkflowStep | undefined,
  step: T,
  editedPath?: InlinePath,
  retainedIds?: ReadonlySet<string>
): T {
  // Also discard a stray snapshot on a non-workflow client step.
  const next = { ...step };
  if (next.type !== STEP_TYPES.WORKFLOW) {
    if (!(PROMPT_PROPERTIES.RESOLVED_WORKFLOW in next)) return step;
    delete next[PROMPT_PROPERTIES.RESOLVED_WORKFLOW];
    return next;
  }
  if (typeof next.workflow === "string") {
    const snapshot =
      previous?.type === STEP_TYPES.WORKFLOW &&
      previous.workflow === next.workflow
        ? previous.resolvedWorkflow
        : undefined;
    if (snapshot) {
      const supplied = next.resolvedWorkflow;
      if (
        supplied &&
        (editedPath !== undefined || serverBuiltSnapshots.has(supplied))
      ) {
        const definition =
          editedPath === undefined
            ? supplied.definition // Already carried by this process; never from JSON.
            : carryDefinition(
                snapshot.definition,
                supplied.definition,
                editedPath.length ? editedPath : undefined,
                retainedIds
              );
        if (!isMultiStepInlineDefinition(definition))
          throw new Error(
            "A file workflow snapshot requires a queue definition"
          );
        next.resolvedWorkflow = { ...snapshot, definition };
        serverBuiltSnapshots.add(next.resolvedWorkflow);
      } else next.resolvedWorkflow = snapshot;
    } else if (PROMPT_PROPERTIES.RESOLVED_WORKFLOW in next)
      delete next.resolvedWorkflow;
    else return step;
    return next;
  }
  const previousBody =
    previous?.type === STEP_TYPES.WORKFLOW &&
    typeof previous.workflow !== "string"
      ? previous.workflow
      : undefined;
  const workflow = carryDefinition(
    previousBody,
    next.workflow,
    editedPath?.length ? editedPath : undefined,
    retainedIds
  );
  if (
    workflow === next.workflow &&
    !(PROMPT_PROPERTIES.RESOLVED_WORKFLOW in next)
  )
    return step;
  next.workflow = workflow;
  delete next.resolvedWorkflow;
  return next;
}

/** Flatten authored parallel items for identity-based matching. */
function stepsOf(
  body: AuthoredInlineWorkflowDefinition | undefined
): WorkflowStep[] {
  if (!body || !isMultiStepInlineDefinition(body)) return [];
  return (body.steps ?? []).flatMap((item) =>
    PROMPT_PROPERTIES.PARALLEL in item ? item.parallel : [item]
  );
}

function carryDefinition(
  previous: AuthoredInlineWorkflowDefinition | undefined,
  body: AuthoredInlineWorkflowDefinition,
  editedPath?: InlinePath,
  retainedIds?: ReadonlySet<string>
): AuthoredInlineWorkflowDefinition {
  // A body in this set is a finished server-built value: it is returned as is
  // and treated as immutable, so no caller may mutate one after a carry.
  if (editedPath === undefined && serverBuiltDefinitions.has(body)) return body;
  if (!isMultiStepInlineDefinition(body)) {
    return carryStep(
      previous && !isMultiStepInlineDefinition(previous) ? previous : undefined,
      body,
      editedPath?.length ? editedPath.slice(1) : undefined,
      retainedIds
    );
  }
  const oldSteps = stepsOf(previous);
  const byId = new Map(oldSteps.map((step) => [step._runtime?.stepId, step]));
  // Definition-mode edits re-key authored steps by their new positions. When
  // that id now names a different file, a unique unchanged file reference is
  // the remaining identity. Never guess between duplicate references.
  const fileRef = (step: WorkflowStep): string | undefined =>
    step.type === STEP_TYPES.WORKFLOW && typeof step.workflow === "string"
      ? step.workflow
      : undefined;
  const byFile = new Map<string, WorkflowStep[]>();
  for (const step of oldSteps) {
    const ref = fileRef(step);
    if (ref !== undefined) byFile.set(ref, [...(byFile.get(ref) ?? []), step]);
  }
  const newFileCounts = new Map<string, number>();
  for (const step of stepsOf(body)) {
    const ref = fileRef(step);
    if (ref !== undefined)
      newFileCounts.set(ref, (newFileCounts.get(ref) ?? 0) + 1);
  }
  const carry = (step: WorkflowStep): WorkflowStep => {
    const id = step._runtime?.stepId;
    let matched = id === undefined ? undefined : byId.get(id);
    // A step (or nested body) that equals the recorded one in everything,
    // ids and any supplied snapshot included, cannot have been changed by the
    // client, so the server's copy is kept verbatim. The comparison is the
    // canonical form the definition hashes use. Anything that differs falls
    // through to the identity rules below; ids are never trusted below the
    // edited level.
    if (matched && stableStringify(step) === stableStringify(matched))
      return matched;
    const ref = fileRef(step);
    if (ref !== undefined && (!matched || fileRef(matched) !== ref)) {
      const candidates = byFile.get(ref);
      if (candidates?.length === 1 && newFileCounts.get(ref) === 1)
        matched = candidates[0];
    }
    // Only retained ids at this edited level identify duplicates. Minted ids
    // and nested bodies have no such provenance. Otherwise preserve only an
    // actual server-held snapshot identity (the recorded object, or one this process built for an edit of it);
    // otherwise discard the ambiguous copy rather than attach the wrong one.
    const supplied =
      step.type === STEP_TYPES.WORKFLOW ? step.resolvedWorkflow : undefined;
    if (
      editedPath === undefined &&
      !(id !== undefined && retainedIds?.has(id)) &&
      ref !== undefined &&
      (byFile.get(ref)?.length ?? 0) > 1 &&
      !(
        supplied &&
        matched?.type === STEP_TYPES.WORKFLOW &&
        (supplied === matched.resolvedWorkflow ||
          serverBuiltSnapshots.has(supplied))
      )
    )
      matched = undefined;
    return carryStep(
      matched,
      step,
      editedPath && editedPath[0] === id ? editedPath.slice(1) : undefined,
      editedPath?.length && editedPath[0] === id ? retainedIds : undefined
    );
  };
  let changed = false;
  const steps = body.steps?.map((item) => {
    if (PROMPT_PROPERTIES.PARALLEL in item) {
      const parallel = item.parallel.map(carry);
      if (parallel.every((step, index) => step === item.parallel[index]))
        return item;
      changed = true;
      return { ...item, parallel };
    }
    const next = carry(item);
    changed ||= next !== item;
    return next;
  });
  const oldFinal =
    previous && isMultiStepInlineDefinition(previous)
      ? previous.finalStep
      : undefined;
  const finalStep = body.finalStep
    ? carryStep(
        oldFinal,
        body.finalStep,
        editedPath?.[0] === STEP_KEY_FORMAT.FINAL_STEP
          ? editedPath.slice(1)
          : undefined,
        editedPath?.[0] === STEP_KEY_FORMAT.FINAL_STEP ? retainedIds : undefined
      )
    : body.finalStep;
  changed ||= finalStep !== body.finalStep;
  const result = changed
    ? {
        ...body,
        ...(steps === undefined ? {} : { steps }),
        ...(finalStep === undefined ? {} : { finalStep }),
      }
    : body;
  if (editedPath !== undefined || retainedIds !== undefined)
    serverBuiltDefinitions.add(result);
  return result;
}

/**
 * `next`, a step taken from a client, without any `resolvedWorkflow` it
 * supplied (at any depth of its inline body) and with `previous`'s recorded
 * snapshot carried onto it when it still names the same file. Nested wrappers
 * match by stable id, with a unique file-reference fallback after re-keying.
 *
 * @param previous The step being replaced; absent for a brand-new step.
 */
export function carryResolvedWorkflow<T extends WorkflowStep>(
  previous: WorkflowStep | undefined,
  next: T
): T {
  return carryStep(previous, next);
}
