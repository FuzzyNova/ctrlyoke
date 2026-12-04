import {
  SUB_WORKFLOW_SOURCE_KINDS,
  type InlineParentDefinition,
} from "../types/SubWorkflowTypes";
import type {
  InlinePath,
  PromptFile,
  ResolvedWorkflowSnapshot,
} from "../types/CtrlYokeTypes";
import { STEP_KEY_FORMAT } from "../types/DashboardConstants";
import {
  getInlineSubWorkflowPosition,
  materializeInlineSubWorkflow,
  substituteInlineStepName,
} from "../utils/InlineSubWorkflowMaterializer";
import { extractWorkflowName } from "../utils/WorkflowName";
import { buildChildDefinition } from "./ChildDefinitionBuilder";
import { authoredWorkingRoot } from "./InlineInheritedLayer";
import {
  projectInlineDefinition,
  resolveInlineWrapper,
  wrapperBodyOf,
} from "./InlineProjection";

/** A materialized inline definition and the layers it was built over. */
export interface MaterializedInlineChain {
  /** The self-contained definition a real launch of the innermost wrapper would load. */
  definition: PromptFile;
  displayName: string;
  /**
   * The definitions the chain was layered over, outermost first: the
   * top-level parent's authored root, then each materialized level above the
   * innermost one. `ancestors[ancestors.length - 1]` is the immediate parent.
   */
  ancestors: PromptFile[];
  fileSourcePaths: string[];
  /**
   * Where the definition resolves references and workflow-scoped trust from,
   * when the chain crossed a file level: that file's own location (design
   * phase 5 §7.2). Absent for an all-inline chain, whose base is the
   * top-level parent's.
   */
  referenceBase?: InlineParentDefinition;
}

/** What {@link materializeInlineChain} needs from a host to place a file level. */
export interface MaterializeInlineChainOptions {
  /**
   * The reference base of a file level, from its snapshot. The default is the
   * snapshot's own `sourcePath` and the given checkout root; a host that can
   * see the disk maps a path whose checkout is gone (§3.6).
   */
  fileReferenceBase?: (
    snapshot: ResolvedWorkflowSnapshot
  ) => InlineParentDefinition;
  /** The checkout a file level's `sourcePath` lives in, when no mapping is supplied. */
  sourceCheckoutRoot?: string;
}

/** A path segment that no longer names a workflow step with a body to run. */
export class InlineChainSegmentMissingError extends Error {
  constructor(readonly segment: string) {
    super(
      `Workflow step "${segment}" no longer has a definition in its parent`
    );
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
  parentName?: string,
  options: MaterializeInlineChainOptions = {}
): MaterializedInlineChain {
  let level: PromptFile = base;
  let parent: PromptFile = authoredWorkingRoot(base);
  let name = parentName;
  let materialized: { definition: PromptFile; displayName: string } | undefined;
  let referenceBase: InlineParentDefinition | undefined;
  const ancestors: PromptFile[] = [];
  const fileSourcePaths: string[] = [];
  for (const segment of path) {
    const wrapper = resolveInlineWrapper(level, segment);
    const body = wrapperBodyOf(wrapper);
    if (!wrapper || !body) throw new InlineChainSegmentMissingError(segment);
    ancestors.push(parent);
    if (body.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE) {
      // A file level is its own definition (§3.5): built from its snapshot
      // with no layering over the level above, and it becomes the reference
      // base of everything below it, as it does at launch.
      const displayName =
        (typeof body.body.name === "string" && body.body.name.trim()) ||
        extractWorkflowName(body.snapshot.sourcePath);
      // The builder's run bookkeeping (`_runtime`) is a launch's; a Test
      // run's own load adds its own.
      const { _runtime: _launchBookkeeping, ...definition } =
        buildChildDefinition(wrapper, {
          source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
          // §7.2 targets the snapshot body. The independent Test-run load
          // applies the current host vars and settings, as for inline tests.
          hostVars: {},
          settingsDefaults: {},
          displayName,
        });
      materialized = { definition, displayName };
      referenceBase = options.fileReferenceBase?.(body.snapshot) ?? {
        sourceDefinitionPath: body.snapshot.sourcePath,
        trustIdentityPath: body.snapshot.sourcePath,
        ...(options.sourceCheckoutRoot
          ? { sourceCheckoutRoot: options.sourceCheckoutRoot }
          : {}),
      };
      if (referenceBase.sourceDefinitionPath)
        fileSourcePaths.push(referenceBase.sourceDefinitionPath);
    } else {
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
    }
    parent = materialized.definition;
    name = materialized.displayName;
    level = projectInlineDefinition(body.body);
  }
  if (!materialized) {
    throw new Error("An inline path names at least one wrapper");
  }
  return {
    ...materialized,
    ancestors,
    fileSourcePaths,
    ...(referenceBase ? { referenceBase } : {}),
  };
}
