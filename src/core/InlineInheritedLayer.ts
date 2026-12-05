import type {
  AuthoredInlineWorkflowDefinition,
  PromptFile,
} from "../types/CtrlYokeTypes";
import { PROMPT_PROPERTIES } from "../types/DashboardConstants";
import type {
  InlineInheritableKey,
  InlineInheritedValue,
  InlineProjectionInheritedLayer,
} from "../types/WebviewMessageTypes";
import {
  authoredWorkingRoot,
  INLINE_INHERITED_EXECUTION_KEYS,
  layerInlineRoot,
} from "../utils/InlineSubWorkflowMaterializer";
import { projectInlineDefinition } from "./InlineProjection";

/** Every key {@link layerInlineRoot} can hand an inline child. */
const INHERITABLE_KEYS: readonly InlineInheritableKey[] = [
  ...INLINE_INHERITED_EXECUTION_KEYS,
  PROMPT_PROPERTIES.PRIOR_CONTEXT,
  PROMPT_PROPERTIES.MAX_STEPS,
  PROMPT_PROPERTIES.VARS,
  PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
] as InlineInheritableKey[];

// Defined beside the launch's `inheritedParentRootOf`, so both take one root.
export { authoredWorkingRoot };

function hasVars(root: PromptFile): boolean {
  return Object.keys(root.vars ?? {}).length > 0;
}

/**
 * What the innermost of `levels` inherits (design §3): the top-level root
 * (already {@link authoredWorkingRoot}) layered through each enclosing inline
 * definition with the same {@link layerInlineRoot} a launch uses, each value
 * tagged with the level that supplied it. `levels` lists the authored inline
 * definitions from depth 1 down to the innermost frame's; the innermost's own
 * keys are not part of what it inherits.
 */
export function computeInlineInheritedLayer(
  topLevelRoot: PromptFile,
  levels: readonly AuthoredInlineWorkflowDefinition[],
  fileLevels: ReadonlySet<number> = new Set()
): InlineProjectionInheritedLayer {
  // A file level inherits nothing: its own definition is all it runs.
  if (fileLevels.has(levels.length - 1)) return {};
  let effective = topLevelRoot;
  const sources = new Map<InlineInheritableKey, number>();
  for (const key of INHERITABLE_KEYS) {
    if (
      key === PROMPT_PROPERTIES.VARS
        ? hasVars(topLevelRoot)
        : topLevelRoot[key] !== undefined
    ) {
      sources.set(key, 0);
    }
  }
  // Every enclosing level, not the innermost: its own root is what the
  // inherited layer sits beneath.
  levels.slice(0, -1).forEach((authored, index) => {
    const childRoot = projectInlineDefinition(authored);
    if (fileLevels.has(index)) {
      // A file level is its own definition (phase 5 §3.5): nothing above it
      // reaches it, and its own keys, trust roots included, are what the
      // levels below it inherit.
      effective = childRoot;
      sources.clear();
      for (const key of INHERITABLE_KEYS) {
        const supplies =
          key === PROMPT_PROPERTIES.VARS
            ? hasVars(childRoot)
            : childRoot[key] !== undefined;
        if (supplies) sources.set(key, index + 1);
      }
      return;
    }
    effective = layerInlineRoot(effective, childRoot);
    for (const key of INHERITABLE_KEYS) {
      // A child's own trustedExternalRoots never applies (I2).
      if (key === PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS) continue;
      const supplies =
        key === PROMPT_PROPERTIES.VARS
          ? hasVars(childRoot)
          : childRoot[key] !== undefined;
      if (supplies) sources.set(key, index + 1);
    }
  });

  // What the innermost receives is the effective root layered under an empty one.
  const inherited = layerInlineRoot(effective, { steps: [] });
  const layer: Partial<Record<InlineInheritableKey, InlineInheritedValue>> = {};
  for (const key of INHERITABLE_KEYS) {
    const value = inherited[key];
    if (value === undefined) continue;
    if (key === PROMPT_PROPERTIES.VARS && !hasVars(inherited)) continue;
    const fromDepth = sources.get(key);
    if (fromDepth === undefined) continue;
    layer[key] = { value: structuredClone(value), fromDepth };
  }
  return layer;
}
