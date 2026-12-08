/**
 * Linked steps (`STEP_PRESET_REFERENCES_PLAN.md`): a queue step written as
 * `{ preset, params?, name?, enabled?, color? }` stays linked to a step preset
 * of the definition it is written in.
 *
 * References are resolved once, where files are read and written, the way
 * parallel groups are flattened on load and rebuilt on save:
 *
 * - **Read boundary** ({@link expandStepPresetReferences}): a reference
 *   becomes a full ordinary step carrying a {@link PresetLink} marker, so
 *   every reader after the boundary sees an ordinary step.
 * - **Write boundary** ({@link collapseLinkedSteps}): a linked step whose
 *   content still hashes to its marker's fingerprint is written back as the
 *   reference; any other linked step is written in full (detached).
 *
 * Lookup (decision 2): a step uses the map of the definition it is written
 * in. A multi-step inline definition has its own map; a single-step inline
 * root is the child's step written in the parent, so it uses the containing
 * definition's map. There is no fallback to a library or the built-ins.
 *
 * Pure and webview-safe: no Node imports, no logging (callers log what
 * {@link collapseLinkedSteps} reports).
 */
import {
  isMultiStepInlineDefinition,
  type ConditionPreset,
  type InlineSubWorkflowDefinition,
  type PresetLink,
  type StartedPresetLink,
  type StepDisplayProperties,
  type StepPreset,
} from "./CtrlYokeTypes";
import {
  INLINE_ID_FORMAT,
  PROMPT_PROPERTIES,
  STEP_TYPES,
} from "./DashboardConstants";
import type { PresetsPatch } from "./PresetsPatch";
import { materializeStepPreset } from "./StepPresetMaterializer";
import { getDeclaredPreset } from "../utils/McpNamedPresets";
import { isRecord } from "../utils/JsonTypeGuards";
import { jsonDeepEqual } from "../utils/JsonDeepEqual";
import { hashText } from "../utils/HashText";
import { stableStringify } from "../utils/StableJson";
import { stripRunOnlyStepContent } from "../utils/InlineWorkflowDefinitionWalker";

type StepRecord = Record<string, unknown>;

/** The maps a step resolves against. */
export interface StepPresetLinkScope {
  readonly stepPresets?: Readonly<Record<string, StepPreset>>;
  readonly conditions?: Readonly<Record<string, ConditionPreset>>;
}

/** Display fields a reference carries; they override the preset's. */
const DISPLAY_KEYS = [
  PROMPT_PROPERTIES.NAME,
  PROMPT_PROPERTIES.ENABLED,
  PROMPT_PROPERTIES.COLOR,
] as const;

/**
 * Root keys a single-step inline reference takes beside the reference itself
 * (the same as the other single-step inline arms' `worktree`, `vars`,
 * `maxSteps`, `usageGuard`). They belong to the reference, not the preset.
 */
const REFERENCE_ROOT_KEYS = [
  PROMPT_PROPERTIES.WORKTREE,
  PROMPT_PROPERTIES.VARS,
  PROMPT_PROPERTIES.MAX_STEPS,
  PROMPT_PROPERTIES.USAGE_GUARD,
] as const;

/** Keys a fingerprint never covers: display, identity, view and marker. */
const NON_CONTENT_KEYS: readonly string[] = [
  ...DISPLAY_KEYS,
  PROMPT_PROPERTIES.ID,
  PROMPT_PROPERTIES.RUNTIME,
  PROMPT_PROPERTIES.RESOLVED_WORKFLOW,
  PROMPT_PROPERTIES.PRESET_LINK,
  "status",
  "details",
];

// ---------------------------------------------------------------------------
// Predicates
// ---------------------------------------------------------------------------

/** A raw `{ preset, … }` reference, before the read boundary expands it. */
export function isStepPresetReference(value: unknown): value is StepRecord & {
  preset: string;
} {
  return isRecord(value) && typeof value[PROMPT_PROPERTIES.PRESET] === "string";
}

/** A step expanded from a reference, still carrying its marker. */
export function isLinkedStep(value: unknown): value is StepRecord & {
  presetLink: PresetLink;
} {
  if (!isRecord(value)) return false;
  const link = value[PROMPT_PROPERTIES.PRESET_LINK];
  return isRecord(link) && typeof link.preset === "string";
}

/**
 * The node carrying a pending step's `presetLink` marker: the step itself, or
 * for a lane wrapper (a workflow step) the single-step inline root it holds.
 * Undefined when neither is linked. The one place that answers "which node of
 * this step is linked", so a lane root is never missed.
 */
export function linkedNodeOf(
  step: unknown
): (StepRecord & { presetLink: PresetLink }) | undefined {
  if (!isRecord(step)) return undefined;
  if (isLinkedStep(step)) return step;
  const nested = step[PROMPT_PROPERTIES.WORKFLOW_REF];
  if (
    step[PROMPT_PROPERTIES.STEP_TYPE] === STEP_TYPES.WORKFLOW &&
    isRecord(nested) &&
    !isMultiStepInlineDefinition(
      nested as unknown as InlineSubWorkflowDefinition
    ) &&
    isLinkedStep(nested)
  ) {
    return nested;
  }
  return undefined;
}

/**
 * The name of the step preset a step stands for, for display and listings
 * (`workflow_status`, CLI JSON): a pending linked step's marker, a started
 * step's `_runtime.presetLink`, a raw reference, or the same on a lane's
 * single-step inline root. Undefined for an ordinary step.
 */
export function linkedPresetName(step: unknown): string | undefined {
  if (!isRecord(step)) return undefined;
  if (isLinkedStep(step)) return step.presetLink.preset;
  if (isStepPresetReference(step)) return step.preset;
  const runtime = step[PROMPT_PROPERTIES.RUNTIME];
  if (isRecord(runtime) && isRecord(runtime.presetLink)) {
    const started = runtime.presetLink.preset;
    if (typeof started === "string") return started;
  }
  const nested = step[PROMPT_PROPERTIES.WORKFLOW_REF];
  if (
    step[PROMPT_PROPERTIES.STEP_TYPE] === STEP_TYPES.WORKFLOW &&
    isRecord(nested) &&
    !isMultiStepInlineDefinition(
      nested as unknown as InlineSubWorkflowDefinition
    )
  ) {
    return isLinkedStep(nested)
      ? nested.presetLink.preset
      : isStepPresetReference(nested)
        ? nested.preset
        : undefined;
  }
  return undefined;
}

/**
 * Whether a step has started: its `_runtime` holds anything beyond the stable
 * step id, or a file wrapper recorded the file it launched. A started linked
 * step is written in full (a reference would let a later preset edit change
 * what the steps panel shows it ran).
 */
function hasStarted(step: StepRecord): boolean {
  if (step[PROMPT_PROPERTIES.RESOLVED_WORKFLOW] !== undefined) return true;
  const runtime = step[PROMPT_PROPERTIES.RUNTIME];
  return (
    isRecord(runtime) &&
    Object.keys(runtime).some((key) => key !== INLINE_ID_FORMAT.STEP_ID_KEY)
  );
}

function scopeOf(definition: StepRecord): StepPresetLinkScope {
  return {
    stepPresets: isRecord(definition[PROMPT_PROPERTIES.STEP_PRESETS])
      ? (definition[PROMPT_PROPERTIES.STEP_PRESETS] as Record<
          string,
          StepPreset
        >)
      : undefined,
    conditions: isRecord(definition[PROMPT_PROPERTIES.CONDITIONS])
      ? (definition[PROMPT_PROPERTIES.CONDITIONS] as Record<
          string,
          ConditionPreset
        >)
      : undefined,
  };
}

// ---------------------------------------------------------------------------
// Walk
// ---------------------------------------------------------------------------

interface SlotContext {
  /** The maps this slot resolves against. */
  readonly scope: StepPresetLinkScope;
  /**
   * The condition presets an expansion's carried conditions are compared
   * with: the definition the step runs in. A single-step inline root runs in
   * a child with no map of its own, so it has none and they are baked.
   */
  readonly conditions?: Readonly<Record<string, ConditionPreset>>;
  /** A single-step inline root: it also owns the reference root keys. */
  readonly root: boolean;
  /** The definition's `finalStep`, which runs once per pass and stays linked. */
  readonly finalStep: boolean;
  /**
   * A single-step inline root whose wrapper step has started: the child run
   * is materialized, so the root is as frozen as a started step. It has no
   * `_runtime` of its own to show it.
   */
  readonly started: boolean;
}

type SlotVisit = (node: StepRecord, context: SlotContext) => StepRecord;

interface WalkOptions {
  /**
   * Visit only slots that resolve against the walked definition's own map:
   * its queue, parallel members and final step, and the roots of their
   * single-step inline definitions. Nested definitions with a map of their
   * own are left alone.
   */
  readonly sameScope: boolean;
}

/**
 * Visit every step slot of `definition`, replacing a node with what `visit`
 * returns. Mutates the containers it walks, and only assigns where a node was
 * replaced, so a visitor that returns its input leaves the definition
 * untouched. Descends through workflow structure only (`steps`, `parallel`,
 * `finalStep`, nested inline `workflow` objects and file snapshots).
 *
 * @param inlineRoot The definition is an inline `workflow` object, whose root
 *   may itself be a (single-step) reference resolved against `containing`.
 */
function walkDefinition(
  definition: StepRecord,
  containing: StepPresetLinkScope,
  inlineRoot: boolean,
  visit: SlotVisit,
  options: WalkOptions,
  ancestors: Set<object>,
  rootStarted = false
): StepRecord {
  // An aliased YAML anchor can make a document cyclic.
  if (ancestors.has(definition)) return definition;
  let current = definition;
  if (
    inlineRoot &&
    !isMultiStepInlineDefinition(
      current as unknown as InlineSubWorkflowDefinition
    )
  ) {
    current = visit(current, {
      scope: containing,
      conditions: undefined,
      root: true,
      finalStep: false,
      started: rootStarted,
    });
    if (options.sameScope) return current;
  } else if (inlineRoot && options.sameScope) {
    return current;
  }
  ancestors.add(current);
  const own = scopeOf(current);
  const steps = current[PROMPT_PROPERTIES.STEPS];
  if (Array.isArray(steps)) {
    steps.forEach((item, index) => {
      const members = isRecord(item) ? item[PROMPT_PROPERTIES.PARALLEL] : null;
      if (Array.isArray(members)) {
        members.forEach((member, memberIndex) => {
          const next = walkStep(member, own, false, visit, options, ancestors);
          if (next !== member) members[memberIndex] = next;
        });
        return;
      }
      const next = walkStep(item, own, false, visit, options, ancestors);
      if (next !== item) steps[index] = next;
    });
  }
  const finalStep = current[PROMPT_PROPERTIES.FINAL_STEP];
  if (finalStep !== undefined) {
    const next = walkStep(finalStep, own, true, visit, options, ancestors);
    if (next !== finalStep) current[PROMPT_PROPERTIES.FINAL_STEP] = next;
  }
  // A single-step root of type workflow holds a nested definition prepared
  // by this one, so the nested root resolves against this definition's map.
  descendIntoNested(current, own, visit, options, ancestors, rootStarted);
  ancestors.delete(current);
  return current;
}

function walkStep(
  step: unknown,
  scope: StepPresetLinkScope,
  finalStep: boolean,
  visit: SlotVisit,
  options: WalkOptions,
  ancestors: Set<object>
): unknown {
  if (!isRecord(step) || ancestors.has(step)) return step;
  const next = visit(step, {
    scope,
    conditions: scope.conditions,
    root: false,
    finalStep,
    started: false,
  });
  ancestors.add(next);
  // The final step runs once per pass, so its lane is never frozen.
  descendIntoNested(
    next,
    scope,
    visit,
    options,
    ancestors,
    !finalStep && hasStarted(next)
  );
  ancestors.delete(next);
  return next;
}

function descendIntoNested(
  step: StepRecord,
  scope: StepPresetLinkScope,
  visit: SlotVisit,
  options: WalkOptions,
  ancestors: Set<object>,
  wrapperStarted = false
): void {
  if (step[PROMPT_PROPERTIES.STEP_TYPE] !== STEP_TYPES.WORKFLOW) return;
  const nested = step[PROMPT_PROPERTIES.WORKFLOW_REF];
  if (isRecord(nested)) {
    const next = walkDefinition(
      nested,
      scope,
      true,
      visit,
      options,
      ancestors,
      wrapperStarted
    );
    if (next !== nested) step[PROMPT_PROPERTIES.WORKFLOW_REF] = next;
    return;
  }
  if (options.sameScope || typeof nested !== "string") return;
  // A file child's recorded definition resolves against its own map.
  const snapshot = step[PROMPT_PROPERTIES.RESOLVED_WORKFLOW];
  if (!isRecord(snapshot)) return;
  const definition = snapshot[PROMPT_PROPERTIES.SNAPSHOT_DEFINITION];
  if (!isRecord(definition)) return;
  const next = walkDefinition(definition, {}, false, visit, options, ancestors);
  if (next !== definition) {
    snapshot[PROMPT_PROPERTIES.SNAPSHOT_DEFINITION] = next;
  }
}

/** Whether any slot of `definition` satisfies `test`, without changing it. */
function someSlot(
  definition: StepRecord,
  inlineRoot: boolean,
  test: (node: StepRecord) => boolean
): boolean {
  let found = false;
  walkDefinition(
    definition,
    {},
    inlineRoot,
    (node) => {
      found ||= test(node);
      return node;
    },
    { sameScope: false },
    new Set()
  );
  return found;
}

// ---------------------------------------------------------------------------
// Fingerprint
// ---------------------------------------------------------------------------

export interface LinkFingerprintOptions {
  /**
   * The step is a single-step inline root, whose root keys (`worktree`,
   * `vars`, `maxSteps`, `usageGuard`) belong to the reference.
   */
  readonly root?: boolean;
}

/**
 * A stable hash of a linked step's content: everything except its display
 * fields (`name`, `enabled`, `color`), identity (`id`, `_runtime`), view-only
 * fields and the marker. Run content inside a nested inline definition is
 * ignored, and a nested linked step counts as its reference while it is
 * unchanged, so the hash is the same before and after the nested definition
 * is expanded. Independent of key order.
 */
export function linkFingerprint(
  step: object,
  options: LinkFingerprintOptions = {}
): string {
  const content: StepRecord = {
    ...(stripRunOnlyStepContent(step) as StepRecord),
  };
  for (const key of NON_CONTENT_KEYS) delete content[key];
  if (options.root) {
    for (const key of REFERENCE_ROOT_KEYS) delete content[key];
  }
  const nested = content[PROMPT_PROPERTIES.WORKFLOW_REF];
  if (
    content[PROMPT_PROPERTIES.STEP_TYPE] === STEP_TYPES.WORKFLOW &&
    isRecord(nested)
  ) {
    // No map to check here: only whether each nested step is unchanged.
    content[PROMPT_PROPERTIES.WORKFLOW_REF] = collapseDefinition(nested, {
      inlineRoot: true,
      requirePreset: false,
    });
  }
  return hashText(stableStringify(content));
}

// ---------------------------------------------------------------------------
// Expand
// ---------------------------------------------------------------------------

function pickDefined(
  source: StepRecord,
  keys: readonly string[]
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked;
}

function referenceParams(
  reference: StepRecord
): Record<string, string> | undefined {
  const params = reference[PROMPT_PROPERTIES.PARAMS];
  return isRecord(params) && Object.keys(params).length > 0
    ? (structuredClone(params) as Record<string, string>)
    : undefined;
}

/**
 * The step a reference stands for, carrying its marker. An unknown preset or
 * an unusable param gives an unfinished placeholder (an empty prompt step)
 * whose marker records why; it is written back as the same reference.
 */
function expandReference(
  reference: StepRecord,
  context: SlotContext
): StepRecord {
  const name = reference[PROMPT_PROPERTIES.PRESET] as string;
  const params = referenceParams(reference);
  const preset = getDeclaredPreset(context.scope.stepPresets, name);
  let step: StepRecord;
  let inherited: StepDisplayProperties | undefined;
  let unresolved: string | undefined;
  if (!preset) {
    step = { [PROMPT_PROPERTIES.PROMPT]: "" };
    unresolved = `Step preset '${name}' is not defined in this workflow.`;
  } else {
    try {
      step = materializeStepPreset(preset, {
        params,
        name,
        workflowConditions: context.conditions,
        bakeMissingConditions: true,
      }).step as unknown as StepRecord;
      const display = pickDefined(step, DISPLAY_KEYS);
      inherited =
        Object.keys(display).length > 0
          ? (display as StepDisplayProperties)
          : undefined;
    } catch (error) {
      step = { [PROMPT_PROPERTIES.PROMPT]: "" };
      unresolved = error instanceof Error ? error.message : String(error);
    }
  }
  // The preset's step never carries identity or a marker of its own.
  delete step[PROMPT_PROPERTIES.RUNTIME];
  delete step[PROMPT_PROPERTIES.PRESET_LINK];
  Object.assign(step, pickDefined(reference, DISPLAY_KEYS));
  if (context.root) {
    Object.assign(
      step,
      structuredClone(pickDefined(reference, REFERENCE_ROOT_KEYS))
    );
  }
  const runtime = reference[PROMPT_PROPERTIES.RUNTIME];
  if (runtime !== undefined) {
    step[PROMPT_PROPERTIES.RUNTIME] = structuredClone(runtime);
  }
  const link: PresetLink = {
    preset: name,
    ...(params ? { params } : {}),
    fingerprint: linkFingerprint(step, { root: context.root }),
    ...(inherited ? { inherited } : {}),
    ...(unresolved !== undefined ? { unresolved } : {}),
  };
  step[PROMPT_PROPERTIES.PRESET_LINK] = link;
  return step;
}

export interface ExpandStepPresetReferencesOptions {
  /**
   * `definition` is an inline `workflow` object. Its root, when it is a
   * single-step reference, resolves against `containing`.
   */
  readonly inlineRoot?: boolean;
  /** The maps of the definition that contains an inline root. */
  readonly containing?: StepPresetLinkScope;
}

/**
 * The read boundary: `definition` with every `{ preset, … }` reference
 * expanded into a full step carrying a `presetLink` marker, in the queue,
 * parallel members, `finalStep`, nested inline definitions and file
 * snapshots. Returns the input itself when it holds no reference; otherwise a
 * copy, leaving the input untouched. Idempotent.
 */
export function expandStepPresetReferences<T>(
  definition: T,
  options: ExpandStepPresetReferencesOptions = {}
): T {
  if (!isRecord(definition)) return definition;
  const inlineRoot = options.inlineRoot === true;
  if (!someSlot(definition, inlineRoot, isStepPresetReference)) {
    return definition;
  }
  return walkDefinition(
    structuredClone(definition),
    options.containing ?? {},
    inlineRoot,
    (node, context) =>
      isStepPresetReference(node) ? expandReference(node, context) : node,
    { sameScope: false },
    new Set()
  ) as T;
}

// ---------------------------------------------------------------------------
// Collapse
// ---------------------------------------------------------------------------

/**
 * The reference an unchanged linked step stands for: the marker's preset and
 * params, each display field whose value differs from what the preset gave,
 * an inline root's own root keys, and its `_runtime`.
 */
function toReference(step: StepRecord, root: boolean): StepRecord {
  const link = step[PROMPT_PROPERTIES.PRESET_LINK] as PresetLink;
  const reference: StepRecord = { [PROMPT_PROPERTIES.PRESET]: link.preset };
  if (link.params && Object.keys(link.params).length > 0) {
    reference[PROMPT_PROPERTIES.PARAMS] = structuredClone(link.params);
  }
  const inherited = (link.inherited ?? {}) as Record<string, unknown>;
  for (const key of DISPLAY_KEYS) {
    const value = step[key];
    if (value !== undefined && value !== inherited[key]) {
      reference[key] = value;
    }
  }
  if (root) Object.assign(reference, pickDefined(step, REFERENCE_ROOT_KEYS));
  if (step[PROMPT_PROPERTIES.RUNTIME] !== undefined) {
    reference[PROMPT_PROPERTIES.RUNTIME] = step[PROMPT_PROPERTIES.RUNTIME];
  }
  return reference;
}

function withoutMarker(step: StepRecord): StepRecord {
  const { [PROMPT_PROPERTIES.PRESET_LINK]: _link, ...rest } = step;
  return rest;
}

/** Why the write boundary wrote a linked step in full. */
export const LINK_DETACH_REASONS = {
  /** Its content no longer matches the expansion (edited outside the preset). */
  EDITED: "edited",
  /** Its definition no longer declares the preset. */
  PRESET_MISSING: "presetMissing",
} as const;

export type LinkDetachReason =
  (typeof LINK_DETACH_REASONS)[keyof typeof LINK_DETACH_REASONS];

export interface DetachedLinkedStep {
  readonly preset: string;
  readonly reason: LinkDetachReason;
  /** The step's display name, for a log line. */
  readonly name?: string;
  /**
   * The detached step is a single-step inline definition's own root (a lane),
   * which resolves against its parent's map rather than one of its own.
   */
  readonly root?: boolean;
}

export interface CollapseLinkedStepsOptions {
  /** As {@link ExpandStepPresetReferencesOptions.inlineRoot}. */
  readonly inlineRoot?: boolean;
  /** As {@link ExpandStepPresetReferencesOptions.containing}. */
  readonly containing?: StepPresetLinkScope;
  /** Told about each linked step written in full instead of as a reference. */
  readonly onDetached?: (detached: DetachedLinkedStep) => void;
}

interface CollapseSettings extends CollapseLinkedStepsOptions {
  /** Detach a resolved linked step whose preset its map no longer declares. */
  readonly requirePreset: boolean;
}

/** Whether a linked step keeps what it ran: it started, and is not a final step. */
function isFrozen(
  step: StepRecord & { presetLink: PresetLink },
  context: SlotContext
): boolean {
  // A started queue step keeps what it ran. The final step runs once per
  // pass, so it stays linked. An unresolved placeholder ran nothing (it failed
  // as an internal error), so it keeps its reference and its `_runtime`.
  return (
    !context.finalStep &&
    step.presetLink.unresolved === undefined &&
    (context.started || hasStarted(step))
  );
}

/**
 * Why a pending linked step can no longer be written as its reference, or
 * undefined when it can.
 */
function detachReason(
  step: StepRecord & { presetLink: PresetLink },
  context: SlotContext,
  requirePreset: boolean
): LinkDetachReason | undefined {
  const link = step.presetLink;
  if (linkFingerprint(step, { root: context.root }) !== link.fingerprint) {
    return LINK_DETACH_REASONS.EDITED;
  }
  // An unresolved reference is written back as it was authored; a resolved
  // one whose preset left the map would become a broken reference.
  if (
    requirePreset &&
    link.unresolved === undefined &&
    !getDeclaredPreset(context.scope.stepPresets, link.preset)
  ) {
    return LINK_DETACH_REASONS.PRESET_MISSING;
  }
  return undefined;
}

function collapseNode(
  step: StepRecord,
  context: SlotContext,
  settings: CollapseSettings
): StepRecord {
  if (!isLinkedStep(step)) return step;
  if (isFrozen(step, context)) return withoutMarker(step);
  const reason = detachReason(step, context, settings.requirePreset);
  if (reason !== undefined) {
    settings.onDetached?.({
      preset: step.presetLink.preset,
      reason,
      ...(typeof step.name === "string" ? { name: step.name } : {}),
      ...(context.root ? { root: true } : {}),
    });
    return withoutMarker(step);
  }
  return toReference(step, context.root);
}

/**
 * Drop, in place, the marker of every linked step of `definition` that the
 * write boundary ({@link collapseLinkedSteps}) would write in full (edited,
 * its preset gone, or started), reporting each one that is still pending
 * through `onDetached`. A step detached by a write stays detached in memory,
 * so the next write neither detaches it again nor logs it again. Mutates
 * `definition`; returns it.
 */
export function detachStaleLinks<T>(
  definition: T,
  options: CollapseLinkedStepsOptions = {}
): T {
  if (!isRecord(definition)) return definition;
  const inlineRoot = options.inlineRoot === true;
  if (!someSlot(definition, inlineRoot, isLinkedStep)) return definition;
  walkDefinition(
    definition,
    options.containing ?? {},
    inlineRoot,
    (node, context) => {
      if (!isLinkedStep(node)) return node;
      if (isFrozen(node, context)) return withoutMarkerInPlace(node);
      const reason = detachReason(node, context, true);
      if (reason === undefined) return node;
      options.onDetached?.({
        preset: node.presetLink.preset,
        reason,
        ...(typeof node.name === "string" ? { name: node.name } : {}),
        ...(context.root ? { root: true } : {}),
      });
      return withoutMarkerInPlace(node);
    },
    { sameScope: false },
    new Set()
  );
  return definition;
}

function withoutMarkerInPlace(step: StepRecord): StepRecord {
  delete step[PROMPT_PROPERTIES.PRESET_LINK];
  return step;
}

/**
 * The write boundary: `definition` with every linked step turned back into
 * its reference when its content still hashes to its marker's fingerprint,
 * and written in full (detached, reported through `onDetached`) when it does
 * not or its preset is gone. A started queue step is written in full. No
 * `presetLink` survives. Returns the input itself when it holds no linked
 * step; otherwise a copy.
 */
export function collapseLinkedSteps<T>(
  definition: T,
  options: CollapseLinkedStepsOptions = {}
): T {
  return collapseDefinition(definition, { ...options, requirePreset: true });
}

function collapseDefinition<T>(definition: T, settings: CollapseSettings): T {
  if (!isRecord(definition)) return definition;
  const inlineRoot = settings.inlineRoot === true;
  if (!someSlot(definition, inlineRoot, isLinkedStep)) return definition;
  return walkDefinition(
    structuredClone(definition),
    settings.containing ?? {},
    inlineRoot,
    (node, context) => collapseNode(node, context, settings),
    { sameScope: false },
    new Set()
  ) as T;
}

/**
 * One step leaving every definition (the clipboard): an unchanged linked
 * step becomes its reference and an edited one loses its marker, as does
 * every linked step inside its inline definition. With no map to check, the
 * presets are assumed to exist.
 */
export function collapseLinkedStep<T extends object>(step: T): T {
  const settings: CollapseSettings = { requirePreset: false };
  const container = collapseDefinition(
    { [PROMPT_PROPERTIES.STEPS]: [step] },
    settings
  );
  return (container[PROMPT_PROPERTIES.STEPS] as T[])[0];
}

/**
 * `definition` with every resolved linked step turned into an ordinary step
 * with the same content (its marker dropped), at every depth. An unresolved
 * placeholder keeps its marker, so it is still written back as the reference
 * it was. For content leaving its definition with nothing to check a link
 * against (the clipboard). Returns the input itself when nothing changes.
 */
export function unlinkStepPresetSteps<T>(
  definition: T,
  options: Pick<ExpandStepPresetReferencesOptions, "inlineRoot"> = {}
): T {
  if (!isRecord(definition)) return definition;
  const inlineRoot = options.inlineRoot === true;
  const resolvedLink = (node: StepRecord) =>
    isLinkedStep(node) && node.presetLink.unresolved === undefined;
  if (!someSlot(definition, inlineRoot, resolvedLink)) return definition;
  return walkDefinition(
    structuredClone(definition),
    {},
    inlineRoot,
    (node) => (resolvedLink(node) ? withoutMarker(node) : node),
    { sameScope: false },
    new Set()
  ) as T;
}

// ---------------------------------------------------------------------------
// Same-scope rewrites (preset edits, steps that move between definitions)
// ---------------------------------------------------------------------------

function unchangedPendingLink(step: StepRecord, context: SlotContext): boolean {
  return (
    isLinkedStep(step) &&
    !isFrozen(step, context) &&
    linkFingerprint(step, { root: context.root }) ===
      step.presetLink.fingerprint
  );
}

/**
 * Re-expand every unchanged linked step of `definition` that has not started
 * and refers to `presetName` in the definition's own map (stage 2 of the
 * plan: a preset edit reaches pending linked steps). Display overrides,
 * params and `_runtime` are kept. Nested definitions with their own map are
 * left alone. Returns a copy.
 */
export function reexpandLinkedSteps<T>(definition: T, presetName: string): T {
  if (!isRecord(definition)) return definition;
  return walkDefinition(
    structuredClone(definition),
    {},
    false,
    (node, context) =>
      unchangedPendingLink(node, context) &&
      (node.presetLink as PresetLink).preset === presetName
        ? expandReference(toReference(node, context.root), context)
        : node,
    { sameScope: true },
    new Set()
  ) as T;
}

export interface StepPresetMapChangeResult<T> {
  /** A copy with the affected linked steps rewritten; the input when none was. */
  readonly definition: T;
  /** Whether any linked step was re-expanded, retargeted, resolved or detached. */
  readonly changed: boolean;
  /** Pending linked steps that lost their link because their preset was deleted. */
  readonly detached: readonly DetachedLinkedStep[];
}

/**
 * The one rule for a definition's `stepPresets` map changing (decision 7 of
 * the plan): `definition` already carries the new map, and `previous` is the
 * map it replaced. Every unchanged linked step that has not started and is not
 * frozen (the final step included) is brought in line with it:
 *
 * - its preset's content changed: it is re-expanded (new content, new
 *   fingerprint), keeping its display overrides, params and `_runtime`;
 * - its preset was renamed (`renames`, old name to new name): it is retargeted
 *   to the new name and stays linked;
 * - its preset was deleted: it loses its marker and stays as a full step;
 * - it is an unresolved placeholder and its preset now exists: it is expanded.
 *
 * Steps that started, and steps edited outside the preset (they detach when
 * written), are left as they are. Only slots resolving against the
 * definition's own map are visited. Pure; the caller logs `detached`.
 */
export function applyStepPresetMapChange<T>(
  definition: T,
  previous: Readonly<Record<string, StepPreset>> | undefined,
  renames: Readonly<Record<string, string>> = {}
): StepPresetMapChangeResult<T> {
  const unchanged = { definition, changed: false, detached: [] };
  if (!isRecord(definition) || !someSlot(definition, false, isLinkedStep)) {
    return unchanged;
  }
  const detached: DetachedLinkedStep[] = [];
  let changed = false;
  const next = walkDefinition(
    structuredClone(definition),
    {},
    false,
    (node, context) => {
      if (!unchangedPendingLink(node, context)) return node;
      const link = (node as StepRecord & { presetLink: PresetLink }).presetLink;
      const target = renames[link.preset] ?? link.preset;
      const nextPreset = getDeclaredPreset(context.scope.stepPresets, target);
      if (link.unresolved !== undefined) {
        if (!nextPreset) return node;
        const resolved = expandReference(
          toReference(node, context.root),
          context
        );
        if (
          (resolved[PROMPT_PROPERTIES.PRESET_LINK] as PresetLink).unresolved !==
          undefined
        ) {
          return node;
        }
        changed = true;
        return resolved;
      }
      if (!nextPreset) {
        changed = true;
        detached.push({
          preset: link.preset,
          reason: LINK_DETACH_REASONS.PRESET_MISSING,
          ...(typeof node.name === "string" ? { name: node.name } : {}),
        });
        return withoutMarker(node);
      }
      const previousPreset = getDeclaredPreset(previous, link.preset);
      if (
        target === link.preset &&
        previousPreset &&
        jsonDeepEqual(previousPreset, nextPreset)
      ) {
        return node;
      }
      changed = true;
      return expandReference(
        {
          ...toReference(node, context.root),
          [PROMPT_PROPERTIES.PRESET]: target,
        },
        context
      );
    },
    { sameScope: true },
    new Set()
  ) as T;
  return changed ? { definition: next, changed, detached } : unchanged;
}

/**
 * The maps steps written into `definition` resolve against once the same
 * write's presets patch (already merged by `mergePresetsPatch`) is applied.
 * Pass it to {@link adoptLinkedSteps} so a step arriving with a patch that
 * adds its preset keeps its link.
 */
export function linkScopeAfterPatch(
  definition: StepPresetLinkScope | undefined,
  merged: PresetsPatch | undefined
): StepPresetLinkScope {
  return {
    stepPresets: merged?.stepPresets ?? definition?.stepPresets,
    conditions: merged?.conditions ?? definition?.conditions,
  };
}

/**
 * Steps arriving in a definition from somewhere else (another file's steps,
 * a raw step from outside): a raw reference is expanded against `target`; a
 * linked step keeps its link only when `target`'s preset of that name gives
 * the same content, and is otherwise detached, so it can never be written as
 * a reference to a different preset or a missing one. An unresolved
 * placeholder is expanded again when `target` can resolve it.
 */
export function adoptLinkedSteps<T>(
  steps: readonly T[],
  target: StepPresetLinkScope
): T[] {
  const container: StepRecord = {
    [PROMPT_PROPERTIES.STEPS]: [...steps],
    ...(target.stepPresets
      ? { [PROMPT_PROPERTIES.STEP_PRESETS]: target.stepPresets }
      : {}),
    ...(target.conditions
      ? { [PROMPT_PROPERTIES.CONDITIONS]: target.conditions }
      : {}),
  };
  const needsAdoption = someSlot(
    container,
    false,
    (node) => isStepPresetReference(node) || isLinkedStep(node)
  );
  if (!needsAdoption) return [...steps];
  const adopted = walkDefinition(
    { ...container, steps: structuredClone([...steps]) },
    {},
    false,
    (node, context) => adoptNode(node, context),
    { sameScope: true },
    new Set()
  );
  return adopted[PROMPT_PROPERTIES.STEPS] as T[];
}

function adoptNode(node: StepRecord, context: SlotContext): StepRecord {
  if (isStepPresetReference(node)) return expandReference(node, context);
  if (!isLinkedStep(node)) return node;
  if (!unchangedPendingLink(node, context)) return withoutMarker(node);
  const candidate = expandReference(toReference(node, context.root), context);
  const candidateLink = candidate[PROMPT_PROPERTIES.PRESET_LINK] as PresetLink;
  if (node.presetLink.unresolved !== undefined) {
    return candidateLink.unresolved === undefined ? candidate : node;
  }
  // Keep the arriving step's content and display fields, but take the marker
  // from the target's own expansion: the sender's `inherited` display values
  // describe the sender's preset, and trusting them would drop a display
  // field that differs here when the step is written back as a reference.
  return candidateLink.unresolved === undefined &&
    candidateLink.fingerprint === node.presetLink.fingerprint
    ? { ...node, [PROMPT_PROPERTIES.PRESET_LINK]: candidateLink }
    : withoutMarker(node);
}

// ---------------------------------------------------------------------------
// Snapshots and freezing
// ---------------------------------------------------------------------------

/**
 * `steps` with every `presetLink` marker removed at every depth, resolved or
 * not: the content a definition snapshot records is what will execute, and
 * the in-memory marker is not part of it. Returns the input steps themselves
 * when none carries one; otherwise copies.
 */
export function stripStepPresetLinkMarkers<T>(steps: readonly T[]): T[] {
  const container: StepRecord = { [PROMPT_PROPERTIES.STEPS]: [...steps] };
  if (!someSlot(container, false, isLinkedStep)) return [...steps];
  const stripped = walkDefinition(
    structuredClone(container),
    {},
    false,
    (node) => (isLinkedStep(node) ? withoutMarker(node) : node),
    { sameScope: false },
    new Set()
  );
  return stripped[PROMPT_PROPERTIES.STEPS] as T[];
}

function startedLinkOf(link: PresetLink): StartedPresetLink {
  return {
    preset: link.preset,
    ...(link.params ? { params: structuredClone(link.params) } : {}),
  };
}

/**
 * The step a linked queue step becomes when its first attempt starts
 * (decision 8): a plain step holding the full expansion, with the preset it
 * came from recorded as `_runtime.presetLink`. A started step is never
 * re-expanded, so retries reuse this text and later preset edits do not touch
 * it. A lane wrapper's single-step inline root freezes with it. An
 * unresolved placeholder keeps its marker (it has no expansion to freeze),
 * and so does anything that is not linked. Returns the input itself when
 * there is nothing to freeze; otherwise a copy.
 */
export function freezeLinkedStep<T extends object>(step: T): T {
  const record = step as unknown as StepRecord;
  let frozen: StepRecord | undefined;
  let link: PresetLink | undefined;
  if (isLinkedStep(record) && record.presetLink.unresolved === undefined) {
    link = record.presetLink;
    frozen = withoutMarker(record);
  }
  const nested = (frozen ?? record)[PROMPT_PROPERTIES.WORKFLOW_REF];
  if (
    isRecord(nested) &&
    !isMultiStepInlineDefinition(
      nested as unknown as InlineSubWorkflowDefinition
    ) &&
    isLinkedStep(nested) &&
    nested.presetLink.unresolved === undefined
  ) {
    link ??= nested.presetLink;
    frozen = {
      ...(frozen ?? record),
      [PROMPT_PROPERTIES.WORKFLOW_REF]: withoutMarker(nested),
    };
  }
  if (!frozen || !link) return step;
  const runtime = isRecord(frozen[PROMPT_PROPERTIES.RUNTIME])
    ? (frozen[PROMPT_PROPERTIES.RUNTIME] as StepRecord)
    : {};
  frozen[PROMPT_PROPERTIES.RUNTIME] = {
    ...runtime,
    presetLink: startedLinkOf(link),
  };
  return frozen as unknown as T;
}
