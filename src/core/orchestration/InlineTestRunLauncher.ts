import type {
  InlinePath,
  PromptFile,
  RunRef,
  WorkflowKey,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_TEST_RUN_REFUSAL_REASONS,
  STEP_KEY_FORMAT,
  SUB_WORKFLOW_WORKTREE_PLACEMENTS,
  type InlineTestRunRefusalReason,
} from "../../types/DashboardConstants";
import type {
  ChildRunLaunchContext,
  InlineParentDefinition,
  SubWorkflowInstance,
  SubWorkflowInstanceFactory,
} from "../../types/SubWorkflowTypes";
import { inlinePathKey } from "../../utils/InlinePath";
import { classifyInlineChildWorktree } from "../../utils/InlineSubWorkflowMaterializer";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { hasStarted } from "../../utils/StepStatusDerivation";
import {
  InlineChainSegmentMissingError,
  materializeInlineChain,
} from "../InlineChainMaterializer";
import { ChildLineageBusyError } from "./ChildLineageReservation";
import { waitForRunIdentity } from "./SubWorkflowLauncher";
import type { WorkflowLineageRepository } from "./WorkflowLineageRepository";

/** A Test run was refused before it launched anything. */
export class InlineTestRunRefusedError extends Error {
  constructor(
    readonly reason: InlineTestRunRefusalReason,
    message: string
  ) {
    super(message);
    this.name = "InlineTestRunRefusedError";
  }
}

/** The parent a Test run is opened on, read fresh from where it lives. */
export interface InlineTestRunBase {
  definition: PromptFile;
  definitionRevision: number;
  /** Reference and trust paths of the top-level parent (D13, I2). */
  parentDefinition: InlineParentDefinition;
}

/** The narrow surface the launcher needs from the host. */
export interface InlineTestRunLauncherDeps {
  /** State root holding the run storage. */
  workspaceRoot: string;
  lineages: Pick<
    WorkflowLineageRepository,
    "resolveTestLineage" | "tryReadDescriptor"
  >;
  /**
   * The draft or run the Test run is opened on, as it is on disk or in its
   * resident instance now. Never a projection session.
   */
  readBase(base: WorkflowLineageViewAddress): Promise<InlineTestRunBase>;
  /** Builds the instance the test executes in; it is not a child of anything. */
  createInstance: SubWorkflowInstanceFactory;
  /** Called once the test run's execution has settled, or its launch failed. */
  releaseInstance?(instance: SubWorkflowInstance): void;
}

export interface InlineTestRunRequest {
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
  /** The base's definition revision the caller last saw committed. */
  expectedDefinitionRevision: number;
}

/** A launched Test run. */
export interface InlineTestRunHandle {
  /** The test lineage, shared by every Test run of this path. */
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** Settles when the run's execution cycle ends (the instance is released after). */
  done: Promise<void>;
}

/**
 * Launch an inline workflow's Test run (I4): the version the parent actually
 * committed, materialized through every enclosing level as a real launch
 * would, run in its own test lineage with its own runner lock. It has no
 * `parentRun`, so it never continues or modifies a run of its parent, and it
 * does not lock the parent.
 */
export class InlineTestRunLauncher {
  constructor(private readonly deps: InlineTestRunLauncherDeps) {}

  async launch(request: InlineTestRunRequest): Promise<InlineTestRunHandle> {
    const { base, inlinePath } = request.address;
    this.assertCommittedPath(inlinePath);
    const key = inlinePathKey(inlinePath);

    const { definition, definitionRevision, parentDefinition } =
      await this.readBase(base);
    if (definitionRevision !== request.expectedDefinitionRevision) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.STALE_REVISION,
        "The parent workflow changed since this inline workflow was last saved " +
          `(revision ${definitionRevision}, expected ${request.expectedDefinitionRevision}). ` +
          "Wait for it to save, or reload it, then run the test again."
      );
    }
    const descriptor = await this.deps.lineages.tryReadDescriptor(
      this.deps.workspaceRoot,
      base.workflowKey
    );
    if (!descriptor || descriptor.testRunOf) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.BASE_UNAVAILABLE,
        descriptor
          ? "A Test run cannot itself be the parent of another Test run."
          : `Workflow ${base.workflowKey} no longer exists.`
      );
    }

    let chain;
    try {
      chain = materializeInlineChain(
        definition,
        inlinePath,
        descriptor.workflowName
      );
    } catch (error) {
      if (!(error instanceof InlineChainSegmentMissingError)) throw error;
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.WRAPPER_MISSING,
        error.message
      );
    }
    if (hasStarted(chain.levelOneWrapper)) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.READ_ONLY,
        "This inline workflow's step has already started in its parent run, so it is read-only and cannot be test-run from here."
      );
    }
    assertPlacementSupported(chain.definition);

    return this.start({
      rootWorkflowKey: base.workflowKey,
      inlinePathKey: key,
      definition: chain.definition,
      displayName: chain.displayName,
      parentDefinition,
    });
  }

  /** Every segment must name a wrapper the parent holds; a pending one is not there yet. */
  private assertCommittedPath(path: InlinePath): void {
    if (
      path.length === 0 ||
      path.some((segment) => segment.startsWith(STEP_KEY_FORMAT.PENDING_PREFIX))
    ) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.UNCOMMITTED,
        "This inline workflow has not been saved to its parent yet. Add a step to it, then run the test."
      );
    }
  }

  private async readBase(
    base: WorkflowLineageViewAddress
  ): Promise<InlineTestRunBase> {
    try {
      return await this.deps.readBase(base);
    } catch (error) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.BASE_UNAVAILABLE,
        `The parent workflow could not be read: ${getErrorMessage(error)}`
      );
    }
  }

  private async start(input: {
    rootWorkflowKey: WorkflowKey;
    inlinePathKey: string;
    definition: PromptFile;
    displayName: string;
    parentDefinition: InlineParentDefinition;
  }): Promise<InlineTestRunHandle> {
    const { parentDefinition } = input;
    const launchContext: ChildRunLaunchContext = {
      ...(parentDefinition.sourceDefinitionPath
        ? { sourceDefinitionPath: parentDefinition.sourceDefinitionPath }
        : {}),
      ...(parentDefinition.trustIdentityPath
        ? { trustIdentityPath: parentDefinition.trustIdentityPath }
        : {}),
      ...(parentDefinition.sourceCheckoutRoot
        ? { sourceCheckoutRoot: parentDefinition.sourceCheckoutRoot }
        : {}),
      // SEAM (round 17): `executionRoot`/`executionCheckoutRoot` (the I11
      // placement), `testIsolation` and `referenceParent` belong here.
      ...(parentDefinition.sourceDefinitionPath
        ? { ancestorPaths: [parentDefinition.sourceDefinitionPath] }
        : {}),
    };
    const instance = this.deps.createInstance({
      concurrent: false,
      ancestorPaths: launchContext.ancestorPaths ?? [],
    });
    let handedOver = false;
    try {
      await instance.loadFromMemoryOrThrow(
        input.definition,
        input.displayName,
        {
          parentDefinition,
          launchContext,
          testRun: {
            rootWorkflowKey: input.rootWorkflowKey,
            inlinePathKey: input.inlinePathKey,
          },
        }
      );
      const execution = instance.executeLoadedPromptFile();
      const identity = await waitForRunIdentity(instance, execution);
      if (!identity?.workflowKey || !identity.runRef) {
        throw new Error("The Test run did not create a run identity");
      }
      handedOver = true;
      const done = execution.finally(() =>
        this.deps.releaseInstance?.(instance)
      );
      return {
        workflowKey: identity.workflowKey,
        runRef: identity.runRef,
        done,
      };
    } catch (error) {
      throw await this.translateLaunchFailure(error);
    } finally {
      if (!handedOver) {
        await instance.releaseLaunchReservation?.();
        this.deps.releaseInstance?.(instance);
      }
    }
  }

  /** A busy test lineage is the "already running" refusal, naming the run. */
  private async translateLaunchFailure(error: unknown): Promise<unknown> {
    if (!(error instanceof ChildLineageBusyError)) return error;
    const run = error.runRef ? `run ${error.runRef}` : "an earlier run";
    const why =
      error.executionState === undefined
        ? "is still running"
        : `is still ${error.executionState}`;
    return refusal(
      INLINE_TEST_RUN_REFUSAL_REASONS.ALREADY_RUNNING,
      `A Test run of this inline workflow is already in progress: ${run} of ${error.workflowKey} ${why}. Stop or finish it first.`
    );
  }
}

function refusal(
  reason: InlineTestRunRefusalReason,
  message: string
): InlineTestRunRefusedError {
  return new InlineTestRunRefusedError(reason, message);
}

/**
 * Until round 17's isolated placement (I11, `testIsolation`) lands, a Test run
 * uses the materialized placement, so the one placement that cannot touch a
 * real checkout is accepted: the child's own managed worktree that does not
 * merge. Everything else is refused here:
 *
 * - no `worktree` key (inherits the parent's checkout) and `worktree: false`
 *   would run in the workspace checkout;
 * - a named worktree would reuse a worktree the user owns;
 * - `merge: true` would land the test's changes in the parent's checkout.
 */
function assertPlacementSupported(definition: PromptFile): void {
  const { ownsCheckout, plan } = classifyInlineChildWorktree(definition);
  if (
    ownsCheckout &&
    plan.placement === SUB_WORKFLOW_WORKTREE_PLACEMENTS.MANAGED &&
    !plan.mergesIntoParent
  ) {
    return;
  }
  const detail = !ownsCheckout
    ? "it has no worktree of its own, so it would run in its parent's checkout"
    : plan.placement === SUB_WORKFLOW_WORKTREE_PLACEMENTS.MAIN_CHECKOUT
      ? "it runs in the workspace checkout (worktree: false)"
      : plan.placement === SUB_WORKFLOW_WORKTREE_PLACEMENTS.NAMED
        ? "it uses a named worktree, which a Test run never reuses"
        : "it merges into its parent's checkout";
  throw refusal(
    INLINE_TEST_RUN_REFUSAL_REASONS.UNSUPPORTED_PLACEMENT,
    `This inline workflow cannot be test-run yet: ${detail}. ` +
      'Give it its own managed worktree with merge off ({ mode: "managed" }) to test it in isolation.'
  );
}
