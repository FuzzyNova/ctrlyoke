import type {
  InlinePath,
  PromptFile,
  SubWorkflowStep,
  AuthoredInlineWorkflowDefinition,
} from "../types/CtrlYokeTypes";
import { STEP_KEY_FORMAT } from "../types/DashboardConstants";
import {
  getInlineSubWorkflowPosition,
  materializeInlineSubWorkflow,
  substituteInlineStepName,
} from "../utils/InlineSubWorkflowMaterializer";
import { authoredWorkingRoot } from "./InlineInheritedLayer";
import {
  projectInlineDefinition,
  resolveInlineWrapper,
} from "./InlineProjection";

/** A materialized inline definition, with the level-1 wrapper it came from. */
export interface MaterializedInlineChain {
  /** The self-contained definition a real launch of the innermost wrapper would load. */
  definition: PromptFile;
  displayName: string;
  /** The wrapper step in `base` that the first path segment names. */
  levelOneWrapper: SubWorkflowStep;
  /**
   * The definitions the chain was layered over, outermost first: the
   * top-level parent's authored root, then each materialized level above the
   * innermost one. `ancestors[ancestors.length - 1]` is the immediate parent.
   */
  ancestors: PromptFile[];
}

/** A path segment that no longer names an inline workflow step. */
export class InlineChainSegmentMissingError extends Error {
  constructor(readonly segment: string) {
    super(`Inline workflow step "${segment}" no longer exists in its parent`);
    this.name = "InlineChainSegmentMissingError";
  }
}

/**
 * Fold `materializeInlineSubWorkflow` down an inline path, as a real launch
 * would at each level: the top-level parent is `base`'s authored root
 * ({@link authoredWorkingRoot}: its working root minus the keys settings
 * backfilled), and every deeper level uses the level above's materialized
 * definition as its `parent`. Pure; reads no disk. Wrappers are located in
 * the authored definitions (never in a session), so this sees exactly what the
 * parent holds. `parentName` names the top-level parent for a default label.
 */
export function materializeInlineChain(
  base: PromptFile,
  path: InlinePath,
  parentName?: string
): MaterializedInlineChain {
  let level: PromptFile = base;
  let parent: PromptFile = authoredWorkingRoot(base);
  let name = parentName;
  let materialized: { definition: PromptFile; displayName: string } | undefined;
  let levelOneWrapper: SubWorkflowStep | undefined;
  const ancestors: PromptFile[] = [];
  for (const segment of path) {
    const wrapper = resolveInlineWrapper(level, segment);
    if (!wrapper) throw new InlineChainSegmentMissingError(segment);
    levelOneWrapper ??= wrapper;
    ancestors.push(parent);
    const isFinalStep = segment === STEP_KEY_FORMAT.FINAL_STEP;
    const stepIndex = isFinalStep
      ? -1
      : (level.steps ?? []).findIndex((step) => step === wrapper);
    const vars = (parent.vars ?? {}) as Record<string, string>;
    materialized = materializeInlineSubWorkflow(
      parent,
      vars,
      wrapper,
      getInlineSubWorkflowPosition(
        isFinalStep
          ? { isFinalStep: true, passNumber: 1 }
          : { isFinalStep: false, stepIndex }
      ),
      name,
      substituteInlineStepName(wrapper, vars, stepIndex)
    );
    parent = materialized.definition;
    name = materialized.displayName;
    level = projectInlineDefinition(
      wrapper.workflow as AuthoredInlineWorkflowDefinition
    );
  }
  if (!materialized || !levelOneWrapper) {
    throw new Error("An inline path names at least one wrapper");
  }
  return { ...materialized, levelOneWrapper, ancestors };
}
