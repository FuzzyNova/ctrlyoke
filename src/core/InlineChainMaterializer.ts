import {
  SUB_WORKFLOW_SOURCE_KINDS,
  type InlineParentDefinition,
} from "../types/SubWorkflowTypes";
import type { InlinePath, PromptFile } from "../types/CtrlYokeTypes";
import { STEP_KEY_FORMAT } from "../types/DashboardConstants";
import {
  authoredWorkingRoot,
  getInlineSubWorkflowPosition,
  materializeInlineSubWorkflow,
  substituteInlineStepName,
} from "../utils/InlineSubWorkflowMaterializer";
import { extractWorkflowName } from "../utils/WorkflowName";
import type { SettingsDefaultsSource } from "../types/RunSettingsSnapshot";
import {
  applyLevelSettingsDefaults,
  hostVarsOf,
} from "./ChildDefinitionResolver";
import { buildChildDefinitionBase } from "./ChildDefinitionBuilder";
import { inlineParentRoot } from "./InlineInheritedLayer";
import { LIVE_SETTINGS_SOURCE } from "./orchestration/SettingsDefaultsSources";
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
  /**
   * The recorded `sourcePath` of every file level, outermost first. A host
   * that can see the disk maps each one (a gone worktree, §3.6) after the
   * chain is built, once, rather than building the chain twice.
   */
  fileSourcePaths: string[];
  /** Whether the innermost level is a file workflow (it seeds its own catalogs). */
  innermostIsFile: boolean;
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
  /** The checkout a file level's `sourcePath` lives in. */
  sourceCheckoutRoot?: string;
  /**
   * The settings a file level's seeded catalogs come from; the live settings
   * for a tree that has not started (a Test run's own tree is new).
   */
  settings?: SettingsDefaultsSource;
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
 * ({@link inlineParentRoot}: its working root minus the keys settings
 * backfilled, except the effective `worktreePresets`), and every deeper level uses the level above's materialized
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
  const hostVars = hostVarsOf(base);
  let level: PromptFile = base;
  let parent: PromptFile = inlineParentRoot(base);
  let name = parentName;
  let materialized: { definition: PromptFile; displayName: string } | undefined;
  let referenceBase: InlineParentDefinition | undefined;
  let lastIsFile = false;
  let seededParent: PromptFile | undefined;
  const ancestors: PromptFile[] = [];
  const fileSourcePaths: string[] = [];
  for (const segment of path) {
    const wrapper = resolveInlineWrapper(level, segment);
    const body = wrapperBodyOf(wrapper);
    if (!wrapper || !body) throw new InlineChainSegmentMissingError(segment);
    ancestors.push(parent);
    lastIsFile = body.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE;
    if (body.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE) {
      // A file level is its own definition (§3.5): built from its snapshot
      // with no layering over the level above, and it becomes the reference
      // base of everything below it, as it does at launch.
      const displayName =
        (typeof body.body.name === "string" && body.body.name.trim()) ||
        extractWorkflowName(body.snapshot.sourcePath);
      // A file level resolves as a launch resolves it: its settings defaults
      // computed against its own values, so the catalogs a file seeds (the
      // `worktreePresets` a grandchild's `worktree: { use }` resolves
      // against) are the ones it runs with. The definition handed back stays
      // authored (the Test run's own load backfills it), and only the next
      // level's parent keeps the seeded catalogs.
      const fileLevel = applyLevelSettingsDefaults(
        buildChildDefinitionBase(wrapper, {
          source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
          hostVars,
          displayName,
        }),
        true,
        options.settings ?? LIVE_SETTINGS_SOURCE,
        Object.keys(hostVars)
      ).definition;
      const definition = authoredWorkingRoot(fileLevel);
      seededParent = inlineParentRoot(fileLevel);
      materialized = { definition, displayName };
      referenceBase = {
        sourceDefinitionPath: body.snapshot.sourcePath,
        trustIdentityPath: body.snapshot.sourcePath,
        ...(options.sourceCheckoutRoot
          ? { sourceCheckoutRoot: options.sourceCheckoutRoot }
          : {}),
      };
      fileSourcePaths.push(body.snapshot.sourcePath);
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
        substituteInlineStepName(wrapper, vars, stepIndex),
        hostVars
      );
    }
    parent = seededParent ?? materialized.definition;
    seededParent = undefined;
    name = materialized.displayName;
    level = projectInlineDefinition(body.body);
  }
  if (!materialized) {
    throw new Error("An inline path names at least one wrapper");
  }
  return {
    ...materialized,
    innermostIsFile: path.length > 0 && lastIsFile,
    ancestors,
    fileSourcePaths,
    ...(referenceBase ? { referenceBase } : {}),
  };
}
