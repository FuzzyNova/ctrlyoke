import type { InlineCopyProvenance } from "../types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
} from "../types/DashboardConstants";
import type {
  InlineCopyProvenanceChange,
  InlineWrapperTarget,
} from "../types/WebviewMessageTypes";

/** A copy source a webview message carried, checked field by field. */
export function isInlineCopyProvenance(
  source: unknown
): source is InlineCopyProvenance {
  if (typeof source !== "object" || source === null) return false;
  const candidate = source as Record<string, unknown>;
  if (candidate.kind === INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE) {
    return (
      typeof candidate.workflowKey === "string" &&
      candidate.workflowKey.length > 0
    );
  }
  return (
    candidate.kind === INLINE_COPY_REQUEST_SOURCE_KINDS.FILE &&
    typeof candidate.path === "string" &&
    candidate.path.trim().length > 0
  );
}

/**
 * The copy-source change a step save carried, or undefined when it carried
 * none or a malformed one (a malformed change is ignored, never a reason to
 * refuse the save). Only the checked fields are kept.
 */
export function parseInlineCopyProvenanceChange(
  value: unknown
): InlineCopyProvenanceChange | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate.action === INLINE_COPY_PROVENANCE_ACTIONS.CLEAR) {
    return { action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR };
  }
  if (
    candidate.action === INLINE_COPY_PROVENANCE_ACTIONS.RECORD &&
    isInlineCopyProvenance(candidate.source)
  ) {
    const source = candidate.source;
    return {
      action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
      source:
        source.kind === INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE
          ? { kind: source.kind, workflowKey: source.workflowKey }
          : { kind: source.kind, path: source.path },
    };
  }
  return undefined;
}

/** The wrapper step a webview message named, or undefined when it names none. */
export function parseInlineWrapperTarget(
  value: unknown
): InlineWrapperTarget | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate.phase === FINAL_STEP_PHASES.FINAL_STEP) {
    return { phase: FINAL_STEP_PHASES.FINAL_STEP };
  }
  if (
    candidate.phase === FINAL_STEP_PHASES.QUEUE &&
    typeof candidate.index === "number" &&
    Number.isInteger(candidate.index) &&
    candidate.index >= 0
  ) {
    return { phase: FINAL_STEP_PHASES.QUEUE, index: candidate.index };
  }
  return undefined;
}
