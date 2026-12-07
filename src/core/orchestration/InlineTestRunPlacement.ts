import {
  INLINE_PROJECTION_UI_TEXT,
  TEST_RUN_PLACEMENT_KINDS,
  WORKTREE_CONFIG_ORIGINS,
  WORKTREE_MODES,
} from "../../types/DashboardConstants";
import type { TestRunPlacementPreview } from "../../types/ExecutionPreviewTypes";
import type { MaterializedInlineChain } from "../InlineChainMaterializer";
import type {
  ManagedWorktreeConfig,
  PromptFile,
  WorkingFile,
  WorkingFileWorktreeRuntime,
  WorktreeConfig,
} from "../../types/CtrlYokeTypes";
import { localBranchExists, resolveCommit } from "../../utils/GitUtils";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { isolatedManagedWorktree } from "../../utils/TestRunPlacement";
import { toWorktreeObjectConfig } from "../../utils/WorktreeConfigShape";
import {
  isWorktreePresetReference,
  resolveWorktreeConfig,
  WorktreePresetUnresolvedError,
} from "../../types/WorktreePresetResolver";

/** Where a Test run's root executes (I11). */
export type TestRunPlacement =
  /** A fresh, non-merging, kept managed worktree. */
  | {
      kind: typeof TEST_RUN_PLACEMENT_KINDS.ISOLATED;
      worktree: ManagedWorktreeConfig;
    }
  /**
   * The intended placement really is the workspace checkout. `why` finishes
   * "This Test run would run in the workspace checkout because …".
   */
  | { kind: typeof TEST_RUN_PLACEMENT_KINDS.WORKSPACE; why: string }
  /** The ref the test's worktree must start from does not resolve. */
  | {
      kind: typeof TEST_RUN_PLACEMENT_KINDS.UNRESOLVABLE;
      base: string;
      detail: string;
    };

export interface TestRunPlacementInput {
  /** The materialized definition the test runs. */
  definition: PromptFile;
  /** The definitions it was layered over, outermost first (`MaterializedInlineChain.ancestors`). */
  ancestors: readonly PromptFile[];
  /** The worktree the parent run recorded, when the Test run is opened on a run. */
  parentRunWorktree?: WorkingFileWorktreeRuntime;
  /** `defaults.worktree`, which a top-level parent without a `worktree` key resolves. */
  defaultWorktree?: WorktreeConfig;
  /** The checkout whose repository the test's worktree branches in. */
  checkoutRoot: string;
}

const hasWorktreeKey = (definition: object): boolean =>
  Object.prototype.hasOwnProperty.call(definition, "worktree");

/** Placeholders resolve at run start, so an authored `{{var}}` ref cannot be checked here. */
const isUnresolvedPlaceholder = (ref: string): boolean => ref.includes("{{");

/**
 * Where a Test run executes (I11), from the child it would run and the chain
 * above it. The test is never a child of anything, so the result is always
 * written onto its own definition: it creates its worktree under its own run
 * identity and never touches the parent's checkout, lease or worktree.
 *
 * - The child's own managed worktree gives its resolved `base`/`setup`.
 * - The child's own named worktree gives its `base`/`setup` and is never reused.
 * - A child that inherits takes the nearest enclosing definition's worktree.
 *   When that is the top-level parent and the Test run was opened on a run
 *   whose worktree branch still exists, the test branches from that tip;
 *   otherwise from the configured `base` (the repository's `HEAD` when none).
 * - `worktree: false`, or a parent that itself has no worktree, is the
 *   workspace checkout, which the caller must confirm.
 */
export async function resolveTestRunPlacement(
  input: TestRunPlacementInput
): Promise<TestRunPlacement> {
  const { definition, ancestors, checkoutRoot } = input;
  if (hasWorktreeKey(definition)) {
    const own = toPreparedWorktree(definition);
    return own === false
      ? {
          kind: TEST_RUN_PLACEMENT_KINDS.WORKSPACE,
          why: "its worktree is false",
        }
      : isolate(own, checkoutRoot);
  }

  // Inherits: the nearest enclosing definition that states a worktree. The
  // top-level parent always stands for itself, with `defaults.worktree`.
  let ownerIndex = 0;
  for (let index = ancestors.length - 1; index > 0; index--) {
    if (hasWorktreeKey(ancestors[index])) {
      ownerIndex = index;
      break;
    }
  }
  const owner = ancestors[ownerIndex];
  const inherited =
    owner && hasWorktreeKey(owner)
      ? toPreparedWorktree(owner)
      : toWorktreeObjectConfig(input.defaultWorktree);
  if (inherited === false) {
    return {
      kind: TEST_RUN_PLACEMENT_KINDS.WORKSPACE,
      why: "its parent runs in the workspace checkout",
    };
  }
  const recorded =
    ownerIndex === 0 ? input.parentRunWorktree?.branchName : undefined;
  if (recorded && (await localBranchExists(checkoutRoot, recorded))) {
    // The tip is a ref this check just resolved; no second lookup.
    return {
      kind: TEST_RUN_PLACEMENT_KINDS.ISOLATED,
      worktree: isolatedManagedWorktree(
        { base: recorded, setup: inherited.setup },
        true
      ),
    };
  }
  return isolate(inherited, checkoutRoot);
}

/**
 * A definition's own `worktree` in object form, a preset reference resolved
 * against its own catalog (an inline level's arrives already resolved against
 * its parent's). A reference that names no preset is refused, never read as
 * the workspace checkout.
 */
function toPreparedWorktree(definition: PromptFile) {
  const resolution = resolveWorktreeConfig(
    definition.worktree,
    definition.worktreePresets
  );
  if (!resolution.resolved && isWorktreePresetReference(definition.worktree)) {
    throw new WorktreePresetUnresolvedError(definition.worktree);
  }
  return toWorktreeObjectConfig(
    definition.worktree,
    definition.worktreePresets
  );
}

async function isolate(
  source: { base?: string; setup?: string },
  checkoutRoot: string
): Promise<TestRunPlacement> {
  const base = source.base?.trim();
  if (base && !isUnresolvedPlaceholder(base)) {
    try {
      await resolveCommit(checkoutRoot, base);
    } catch (error) {
      return {
        kind: TEST_RUN_PLACEMENT_KINDS.UNRESOLVABLE,
        base,
        detail: getErrorMessage(error),
      };
    }
  }
  return {
    kind: TEST_RUN_PLACEMENT_KINDS.ISOLATED,
    worktree: isolatedManagedWorktree(
      { base: base || undefined, setup: source.setup },
      true
    ),
  };
}

/** The parent a Test run is opened on, as far as its placement is concerned. */
export interface InlineTestRunPlacementContext {
  /** The committed definition of the draft or run the Test run is opened on. */
  baseDefinition: PromptFile;
  /** Whether that base is a run (only a run records a worktree branch to start from). */
  baseIsRun: boolean;
  defaultWorktree?: WorktreeConfig;
  /** The top-level parent's checkout root, else the state root's workspace. */
  checkoutRoot: string;
}

/**
 * Where a Test run of `chain` would execute: the one assembly of
 * {@link resolveTestRunPlacement}'s input, shared by the launcher (which acts
 * on it) and Dry Run (which only reports it), so the two cannot disagree.
 * Reads git, writes nothing.
 */
export function resolveChainTestRunPlacement(
  chain: Pick<MaterializedInlineChain, "definition"> & {
    ancestors: readonly PromptFile[];
  },
  context: InlineTestRunPlacementContext
): Promise<TestRunPlacement> {
  const parentRunWorktree = context.baseIsRun
    ? (context.baseDefinition as WorkingFile)._runtime?.worktree
    : undefined;
  return resolveTestRunPlacement({
    definition: chain.definition,
    ancestors: chain.ancestors,
    ...(parentRunWorktree ? { parentRunWorktree } : {}),
    defaultWorktree: context.defaultWorktree,
    checkoutRoot: context.checkoutRoot,
  });
}

/**
 * A placement as Dry Run reports it. The isolated case is a planned worktree
 * in the shape Dry Run already renders for any worktree; its directory is not
 * known because the run ID that names it is assigned only when the test runs.
 */
export function toTestRunPlacementPreview(
  placement: TestRunPlacement
): TestRunPlacementPreview {
  if (placement.kind !== TEST_RUN_PLACEMENT_KINDS.ISOLATED) return placement;
  const { base, setup } = placement.worktree;
  return {
    kind: placement.kind,
    worktree: {
      mode: WORKTREE_MODES.MANAGED,
      origin: WORKTREE_CONFIG_ORIGINS.AUTHORED,
      ...(base ? { base } : {}),
      ...(setup ? { setupCommand: setup } : {}),
      eligible: true,
      plannedDirectoryIsExact: false,
      plannedDirectoryNotice: base
        ? INLINE_PROJECTION_UI_TEXT.TEST_RUN_PLACEMENT_ISOLATED_NOTE
        : `${INLINE_PROJECTION_UI_TEXT.TEST_RUN_PLACEMENT_ISOLATED_NOTE} ${INLINE_PROJECTION_UI_TEXT.TEST_RUN_PLACEMENT_HEAD_NOTE}`,
    },
  };
}
