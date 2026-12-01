import { TEST_RUN_PLACEMENT_KINDS } from "../../types/DashboardConstants";
import type {
  ManagedWorktreeConfig,
  PromptFile,
  WorkingFileWorktreeRuntime,
  WorktreeConfig,
} from "../../types/CtrlYokeTypes";
import { localBranchExists, resolveCommit } from "../../utils/GitUtils";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { isolatedManagedWorktree } from "../../utils/TestRunPlacement";
import { toWorktreeObjectConfig } from "../../utils/WorktreeConfigShape";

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
    const own = toWorktreeObjectConfig(definition.worktree);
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
  const inherited = toWorktreeObjectConfig(
    owner && hasWorktreeKey(owner) ? owner.worktree : input.defaultWorktree
  );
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
