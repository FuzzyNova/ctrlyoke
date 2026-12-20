import type {
  AuthoredInlineWorkflowDefinition,
  PromptFile,
  WorktreePresets,
} from "../types/CtrlYokeTypes";
import { PROMPT_PROPERTIES } from "../types/DashboardConstants";
import type {
  InlineInheritableKey,
  InlineInheritedValue,
  InlineProjectionInheritedLayer,
} from "../types/WebviewMessageTypes";
import {
  authoredWorkingRoot,
  inlineParentRoot,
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
 * The workflow keys the dashboard's effective-value getters fall back to
 * settings for, so the ones a started tree's snapshot defaults (see
 * `InlineProjectionSettingsDefaults`) can supply.
 */
export const INLINE_SETTINGS_DEFAULT_KEYS: readonly string[] = [
  PROMPT_PROPERTIES.HARNESS,
  PROMPT_PROPERTIES.MODEL,
  PROMPT_PROPERTIES.ADDITIONAL_ARGS,
  PROMPT_PROPERTIES.EXECUTION_MODE,
  PROMPT_PROPERTIES.AGENT,
  PROMPT_PROPERTIES.SKILLS,
  PROMPT_PROPERTIES.RESUME_SESSION,
  PROMPT_PROPERTIES.MCP_SERVERS,
  PROMPT_PROPERTIES.HOOKS,
  PROMPT_PROPERTIES.PRIOR_CONTEXT,
  PROMPT_PROPERTIES.TOOL_PERMISSIONS,
  PROMPT_PROPERTIES.MAX_STEPS,
];

// Defined beside the launch's `inheritedParentRootOf`, so both take one root.
export { authoredWorkingRoot, inlineParentRoot };

/** A file level's definition with the host's variable overrides on top (the resolver's file arm). */
function withHostVars(
  root: PromptFile,
  hostVars: Readonly<Record<string, string>>
): PromptFile {
  return Object.keys(hostVars).length
    ? { ...root, vars: { ...root.vars, ...hostVars } }
    : root;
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
  levels: readonly AuthoredInlineWorkflowDefinition[],
  fileLevels: ReadonlySet<number> = new Set(),
  /** The host's variable overrides (the CLI's `--var`), applied at every level as a launch does. */
  hostVars: Readonly<Record<string, string>> = {}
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
      effective = withHostVars(childRoot, hostVars);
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
    effective = layerInlineRoot(effective, childRoot, hostVars);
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
  const inherited = layerInlineRoot(effective, { steps: [] }, hostVars);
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

/**
 * The catalog an innermost frame's root `worktree: { use }` resolves against
 * (decision 4 of `dev/implemented/WORKTREE_PRESETS_UX_PLAN.md`): the workflow that
 * CONTAINS the inline definition, since the parent creates a child's worktree.
 * That is the top-level root at depth 1 and the enclosing frame's definition
 * below it. A file-child frame is self-contained and uses its own map.
 * `levels` and `fileLevels` are as for {@link computeInlineInheritedLayer}.
 */
export function computeContainingWorktreePresets(
  topLevelRoot: PromptFile,
  levels: readonly AuthoredInlineWorkflowDefinition[],
  fileLevels: ReadonlySet<number> = new Set()
): WorktreePresets | undefined {
  if (levels.length === 0) return undefined;
  const innermost = levels.length - 1;
  const owner: PromptFile = fileLevels.has(innermost)
    ? projectInlineDefinition(levels[innermost])
    : innermost === 0
      ? topLevelRoot
      : projectInlineDefinition(levels[innermost - 1]);
  return owner.worktreePresets
    ? structuredClone(owner.worktreePresets)
    : undefined;
}
