import type { StepPreset } from "./CtrlYokeTypes";
import {
  applyStepPresetMapChange,
  collapseLinkedSteps,
  detachStaleLinks,
  LINK_DETACH_REASONS,
  type CollapseLinkedStepsOptions,
  type DetachedLinkedStep,
} from "./StepPresetLinks";

/**
 * Pure and webview-safe, like `StepPresetLinks`: it cannot import `Log`, so a
 * Node host's logger registers itself here (`Log.ts` does, when it loads) and
 * the dashboard bundle, which has no sink, stays silent.
 */
let detachSink: ((message: string) => void) | undefined;

/** Where the detaching-write log line goes. Registered once by `Log`. */
export function setLinkedStepDetachSink(
  sink: ((message: string) => void) | undefined
): void {
  detachSink = sink;
}

function describeDetach(detached: DetachedLinkedStep): string {
  if (detached.reason !== LINK_DETACH_REASONS.PRESET_MISSING)
    return "its content no longer matches the preset";
  // A lane's root resolves against its parent's map, so a definition written
  // on its own (Extract) has no map to keep the reference against.
  return detached.root
    ? "the single-step definition has no step presets of its own, and its preset lives in the parent workflow"
    : "its workflow no longer defines the preset";
}

function describeDetached(detached: DetachedLinkedStep): string {
  if (detached.name) return `step "${detached.name}"`;
  return detached.root ? "the single-step definition's step" : "a step";
}

/**
 * The write boundary for linked steps (`collapseLinkedSteps`) with the one log
 * line every detaching write owes: a linked step that no longer matches its
 * preset is written in full rather than as a reference, so a write never
 * replaces an edit with the preset's text, and the author is told at info
 * level where it happened (`where` names the write: a file path or an
 * operation such as "Save").
 *
 * The stale marker is dropped from `definition` itself first, so the step
 * stays detached in memory and the next write neither detaches it again nor
 * logs it again. Returns the collapsed copy.
 */
export function collapseLinkedStepsLogged<T>(
  definition: T,
  where: string,
  options: Pick<CollapseLinkedStepsOptions, "inlineRoot" | "containing"> = {}
): T {
  detachStaleLinks(definition, {
    ...options,
    onDetached: (detached) =>
      detachSink?.(
        `[LinkedSteps] Wrote ${describeDetached(detached)} linked to step preset '${detached.preset}' in full, unlinked: ${describeDetach(detached)} (${where})`
      ),
  });
  return collapseLinkedSteps(definition, options);
}

/** The fields of a definition a step preset edit can change. */
export interface StepPresetRewriteTarget {
  steps?: unknown[];
  finalStep?: unknown;
  stepPresets?: Record<string, StepPreset>;
  conditions?: object;
}

/**
 * The single entry point for "this definition's `stepPresets` map just
 * changed" (decision 7 of `STEP_PRESET_REFERENCES_PLAN.md`): `definition`
 * already holds the new map and `previous` is the one it replaced. Pending
 * linked steps (and the final step) are re-expanded, retargeted or detached in
 * place on `definition.steps` / `definition.finalStep`; each detach is logged
 * once. `renames` maps an old preset name to its new one when the write was a
 * rename. Every path that writes a map calls this: the draft, a live run, an
 * on-disk run and an inline projection.
 *
 * @returns whether any step changed, so the caller knows to broadcast steps.
 */
export function reexpandLinkedStepsForPresetChange(
  definition: StepPresetRewriteTarget,
  previous: Readonly<Record<string, StepPreset>> | undefined,
  where: string,
  renames?: Readonly<Record<string, string>>
): boolean {
  const result = applyStepPresetMapChange(definition, previous, renames);
  if (!result.changed) return false;
  definition.steps = result.definition.steps;
  if (result.definition.finalStep !== undefined) {
    definition.finalStep = result.definition.finalStep;
  }
  for (const detached of result.detached) {
    detachSink?.(
      `[LinkedSteps] Step${detached.name ? ` "${detached.name}"` : ""} linked to step preset '${detached.preset}' was unlinked and kept in full: ${describeDetach(detached)} (${where})`
    );
  }
  return true;
}
