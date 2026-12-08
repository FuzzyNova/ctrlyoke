import {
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
  return detached.reason === LINK_DETACH_REASONS.PRESET_MISSING
    ? "its workflow no longer defines the preset"
    : "its content no longer matches the preset";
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
        `[LinkedSteps] Wrote ${detached.name ? `step "${detached.name}"` : "a step"} linked to step preset '${detached.preset}' in full, unlinked: ${describeDetach(detached)} (${where})`
      ),
  });
  return collapseLinkedSteps(definition, options);
}
