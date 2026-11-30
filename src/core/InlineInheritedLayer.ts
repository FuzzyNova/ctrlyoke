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

/**
 * The top-level root as an inline child inherits from it: its authored keys
 * only. A key the working file names in `_runtime.settingsDefaultedKeys` was
 * backfilled from settings, so the child gets it from settings too, never
 * "from the parent".
 */
export function authoredWorkingRoot(definition: PromptFile): PromptFile {
  const root = { ...definition } as Record<string, unknown>;
  const runtime = root[PROMPT_PROPERTIES.RUNTIME] as
    { settingsDefaultedKeys?: readonly string[] } | undefined;
  for (const key of runtime?.settingsDefaultedKeys ?? []) delete root[key];
  delete root[PROMPT_PROPERTIES.RUNTIME];
  return root as PromptFile;
}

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
  levels: readonly AuthoredInlineWorkflowDefinition[]
): InlineProjectionInheritedLayer {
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
