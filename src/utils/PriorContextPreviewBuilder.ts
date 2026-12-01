import {
  buildPriorContextXmlFromItems,
  type PriorContextItem,
} from "../core/HarnessIntegration";
import {
  isParentPriorContext,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import { createPriorContextResolver } from "../core/orchestration/AddressedPriorContextResolver";
import { RunOutputResolver } from "../core/orchestration/RunOutputResolver";
import type { RunOutputProjectionOptions } from "../core/orchestration/RunOutputResolver";
import { parseInlinePriorContextBody } from "./FileReferenceParser";
import { PARENT_OUTPUT_PREVIEW_NOTE } from "../types/DashboardConstants";
import {
  inlinePriorContextRefToSelection,
  parseMergedPriorContextBody,
} from "./PriorContextMerge";

/**
 * Builds the exact XML preview a user will see in the editor when they
 * Ctrl+click an inline $prior-context reference ($previous, $step:N, etc.).
 *
 * Uses the same body parser, inline-reference mapping, prior-context resolver,
 * and `buildPriorContextXmlFromItems` function as live harness injection — if
 * any of those change, the preview changes too.
 */
export class PriorContextPreviewBuilder {
  /**
   * Build the <priorContext> XML preview for a given inline ref string.
   *
   * @param ref       The raw ref body, e.g. "previous", "previous:3", "step:1,3", "all"
   * @param stepCount Number of steps that precede the current prompt (0-based count)
   * @param steps     The workflow steps array from the working file
   * @returns XML string matching the actual injection format, or a comment when
   *          no context is available (step not yet run, missing parent scope,
   *          or out-of-range index)
   */
  static async buildPreview(
    ref: string,
    stepCount: number,
    steps: readonly WorkflowStep[],
    resolver: RunOutputResolver,
    manifestPath: string,
    projectionOptions: RunOutputProjectionOptions
  ): Promise<string> {
    const mergedContexts = parseMergedPriorContextBody(ref);
    const parsed = mergedContexts ? null : parseInlinePriorContextBody(ref);
    const contexts =
      mergedContexts ??
      (parsed ? [inlinePriorContextRefToSelection(parsed.ref)] : []);
    const localContexts = contexts.filter(
      (selection) => !isParentPriorContext(selection.context)
    );
    const parentContexts = contexts.filter((selection) =>
      isParentPriorContext(selection.context)
    );

    const resolvePriorContext = createPriorContextResolver({
      workspaceRoot: projectionOptions.workspaceRoot,
      historyFilePath: manifestPath,
      outputResolver: resolver,
      projectionOptions,
    });

    let localItems: PriorContextItem[] = [];
    if (localContexts.length > 0) {
      try {
        localItems = await resolvePriorContext(localContexts, steps, stepCount);
      } catch {
        localItems = [];
      }
    }

    let parentItems: PriorContextItem[] = [];
    let parentResolved = false;
    if (
      parentContexts.length > 0 &&
      Boolean(projectionOptions.workspaceRoot) &&
      Boolean(manifestPath)
    ) {
      try {
        parentItems = await resolvePriorContext(
          parentContexts,
          steps,
          stepCount
        );
        parentResolved = true;
      } catch {
        parentResolved = false;
      }
    }

    if (
      parentContexts.length > 0 &&
      localContexts.length === 0 &&
      !parentResolved
    ) {
      return `<!-- $${ref}: ${PARENT_OUTPUT_PREVIEW_NOTE} -->`;
    }

    const items = [...localItems, ...parentItems];
    if (items.length === 0) {
      return `<!-- $${ref}: no prior context available at this step position (step output may not have run yet) -->`;
    }

    return buildPriorContextXmlFromItems(items);
  }
}
