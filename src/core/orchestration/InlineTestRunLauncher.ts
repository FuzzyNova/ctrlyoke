import type {
  InlinePath,
  PromptFile,
  RunRef,
  WorkflowKey,
  WorkflowRunAddress,
  WorkingFile,
  WorktreeConfig,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  TEST_RUN_PLACEMENT_KINDS,
  INLINE_TEST_RUN_CONFIRMATION_KINDS,
  INLINE_TEST_RUN_REFUSAL_REASONS,
  STEP_KEY_FORMAT,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  STEP_TYPES,
  CHILD_RUN_TEST_TARGET_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineTestRunConfirmationKind,
  type InlineTestRunRefusalReason,
} from "../../types/DashboardConstants";
import type {
  ChildRunLaunchContext,
  InlineParentDefinition,
  SubWorkflowInstance,
  SubWorkflowInstanceFactory,
  SubWorkflowParentLink,
} from "../../types/SubWorkflowTypes";
import type { ChildRunTestTarget } from "../../types/WebviewMessageTypes";
import { MAX_RUN_ANCESTOR_DEPTH } from "../../types/WorkflowTimelineTypes";
import { stepKeyOfParentLink } from "../StepIdentity";
import {
  findInlinePathStep,
  projectInlineDefinition,
} from "../InlineProjection";
import { inlinePathKey } from "../../utils/InlinePath";
import { sameViewAddress } from "../../utils/WorkflowViewAddress";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { Log } from "../../utils/Log";
import { findParentOutputReads } from "../../utils/ParentOutputReads";
import { hasStarted } from "../../utils/StepStatusDerivation";
import {
  InlineChainSegmentMissingError,
  materializeInlineChain,
} from "../InlineChainMaterializer";
import { computeReferenceParentScope } from "../SubWorkflowLaunchContext";
import { ChildLineageBusyError } from "./ChildLineageReservation";
import {
  resolveChainTestRunPlacement,
  type TestRunPlacement,
} from "./InlineTestRunPlacement";
import { waitForRunIdentity } from "./SubWorkflowLauncher";
import type { WorkflowLineageRepository } from "./WorkflowLineageRepository";

const isCommittedPath = (path: InlinePath): boolean =>
  path.length > 0 &&
  !path.some((segment) => segment.startsWith(STEP_KEY_FORMAT.PENDING_PREFIX));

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

/**
 * A Test run needs the user's yes before it can launch. Nothing was started;
 * asking again with the matching acknowledgement set proceeds.
 */
export class InlineTestRunNeedsConfirmationError extends Error {
  constructor(
    readonly confirmation: InlineTestRunConfirmationKind,
    message: string,
    /** For `parentOutputReads`: each step and the token it reads. */
    readonly details?: string[]
  ) {
    super(message);
    this.name = "InlineTestRunNeedsConfirmationError";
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
  /** `defaults.worktree`, which a top-level parent without a `worktree` key resolves. */
  defaultWorktree?(): WorktreeConfig | undefined;
  /** Builds the instance the test executes in; it is not a child of anything. */
  createInstance: SubWorkflowInstanceFactory;
  /**
   * The parent run's manifest `nextSequence` as it is on disk now: the end of
   * its timeline, from which a reference scope's cutoff is taken. Absent or
   * `undefined` means no scope can be established.
   */
  readRunNextSequence?(
    address: WorkflowRunAddress
  ): Promise<number | undefined>;
  /** Called once the test run's execution has settled, or its launch failed. */
  releaseInstance?(instance: SubWorkflowInstance): void;
  /**
   * A run's own parent link from its manifest: `{}` for a top-level run,
   * `null` when the manifest is gone or unreadable. Needed only to test from
   * a sub-workflow child run ({@link InlineTestRunLauncher.resolveChildRunTarget}).
   */
  readRunParentLink?(
    address: WorkflowRunAddress
  ): Promise<{ parentRun?: SubWorkflowParentLink } | null>;
}

export interface InlineTestRunRequest {
  address: Extract<WorkflowViewAddress, { kind: "inline" }>;
  /** The base's definition revision the caller last saw committed. */
  expectedDefinitionRevision: number;
  /**
   * The user agreed to run although steps read the parent's output. A Test
   * run has no parent run, so such a step fails when it reaches its read;
   * without this the launch stops at `parentOutputReads` first.
   */
  acknowledgeParentOutputReads?: boolean;
  /**
   * Asked when the intended placement really is the workspace checkout
   * (`worktree: false`, or a parent with no worktree): `true` runs the test
   * there, `false` cancels it. It is a per-request callback rather than a
   * launcher dependency because the confirmation belongs to the client that
   * pressed Test run (`ctx.interactionPort`). Absent means not confirmed, so
   * the test is refused: the launcher never runs in a real checkout unasked.
   */
  confirmWorkspaceCheckout?(request: {
    /** The checkout the test would run in. */
    checkoutRoot: string;
    /** Why, finishing "This Test run would run in the workspace checkout because …". */
    why: string;
  }): Promise<boolean>;
  /**
   * Pressed on this sub-workflow child run of the inline workflow. Its wrapper
   * has started by definition, so the read-only rule does not apply; the run
   * must still resolve to `address`. No reference parent is served: the
   * wrapper's parent run has moved past what its step could see.
   */
  fromChildRun?: WorkflowRunAddress;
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
    if (request.fromChildRun) {
      await this.assertChildRunTarget(request.fromChildRun, request.address);
    } else if (hasStarted(chain.levelOneWrapper)) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.READ_ONLY,
        "This inline workflow's step has already started in its parent run, so it is read-only and cannot be test-run from here."
      );
    }
    const referenceParent = request.fromChildRun
      ? undefined
      : await this.readReferenceParent(
          base,
          inlinePath,
          definition,
          definitionRevision
        );
    // A `$parent:` read only warns when no parent run will serve it.
    if (!referenceParent) {
      this.assertParentReadsAcknowledged(chain.definition, request);
    }
    const definitionToRun = await this.placeTest(
      chain,
      base,
      definition,
      parentDefinition,
      request
    );

    return this.start({
      rootWorkflowKey: base.workflowKey,
      inlinePathKey: key,
      definition: definitionToRun,
      displayName: chain.displayName,
      parentDefinition,
      ...(referenceParent ? { referenceParent } : {}),
    });
  }

  /**
   * What a Test run pressed on a sub-workflow child run would test: walk the
   * run's parent links up to the top-level run, collecting each launching
   * step's key as an inline path segment (I10), then check every level of
   * that path is inline in the top-level run's committed definition. Reads
   * only. A file-referenced level has no Test run.
   */
  async resolveChildRunTarget(
    run: WorkflowRunAddress
  ): Promise<ChildRunTestTarget> {
    const unavailable = { kind: CHILD_RUN_TEST_TARGET_KINDS.UNAVAILABLE };
    const readLink = this.deps.readRunParentLink;
    if (!readLink) return unavailable;
    const segments: string[] = [];
    const seen = new Set<string>();
    let current: WorkflowRunAddress = run;
    for (;;) {
      const id = `${current.workflowKey}\0${current.runRef}`;
      if (seen.has(id) || segments.length > MAX_RUN_ANCESTOR_DEPTH) {
        return unavailable;
      }
      seen.add(id);
      let manifest: { parentRun?: SubWorkflowParentLink } | null;
      try {
        manifest = await readLink(current);
      } catch {
        manifest = null;
      }
      if (!manifest) return unavailable;
      if (!manifest.parentRun) break;
      segments.unshift(stepKeyOfParentLink(manifest.parentRun));
      current = {
        workflowKey: manifest.parentRun.workflowKey,
        runRef: manifest.parentRun.runRef,
      };
    }
    if (segments.length === 0) return unavailable;
    const base: WorkflowLineageViewAddress = {
      workflowKey: current.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: current.runRef,
    };
    let definition: PromptFile;
    let definitionRevision: number;
    try {
      ({ definition, definitionRevision } = await this.deps.readBase(base));
    } catch {
      return unavailable;
    }
    let level = definition;
    for (const segment of segments) {
      const step = findInlinePathStep(level, segment);
      if (!step || step.type !== STEP_TYPES.WORKFLOW) return unavailable;
      if (typeof step.workflow === "string") {
        return { kind: CHILD_RUN_TEST_TARGET_KINDS.FILE };
      }
      level = projectInlineDefinition(step.workflow);
    }
    return {
      kind: CHILD_RUN_TEST_TARGET_KINDS.INLINE,
      address: {
        workflowKey: base.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base,
        inlinePath: segments,
      },
      definitionRevision,
    };
  }

  private async assertChildRunTarget(
    run: WorkflowRunAddress,
    address: Extract<WorkflowViewAddress, { kind: "inline" }>
  ): Promise<void> {
    const target = await this.resolveChildRunTarget(run);
    if (target.kind === CHILD_RUN_TEST_TARGET_KINDS.FILE) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.WRAPPER_MISSING,
        SUB_WORKFLOW_DASHBOARD_LABELS.testRunFileChild
      );
    }
    if (
      target.kind !== CHILD_RUN_TEST_TARGET_KINDS.INLINE ||
      !sameViewAddress(target.address, address)
    ) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.FAILED,
        "This sub-workflow run no longer leads to that inline workflow. Open it again, then run the test."
      );
    }
  }

  /**
   * The parent run a level-1 test reads `$parent:` output from, with what the
   * wrapper's step could see of it now (I9). Read from the run's own files:
   * the committed working file and the manifest on disk, never a projection
   * session, and nothing is written. A draft base, a deeper frame (its
   * immediate parent is itself an inline definition) and a wrapper with no
   * boundary yet have no parent run to read.
   */
  private async readReferenceParent(
    base: WorkflowLineageViewAddress,
    inlinePath: InlinePath,
    definition: PromptFile,
    definitionRevision: number
  ): Promise<ChildRunLaunchContext["referenceParent"] | undefined> {
    if (
      base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
      inlinePath.length !== 1
    ) {
      return undefined;
    }
    const runAddress = { workflowKey: base.workflowKey, runRef: base.runRef };
    let nextSequence: number | undefined;
    try {
      nextSequence = await this.deps.readRunNextSequence?.(runAddress);
    } catch {
      return undefined;
    }
    if (nextSequence === undefined || !Number.isFinite(nextSequence)) {
      return undefined;
    }
    const scope = computeReferenceParentScope({
      definition: definition as WorkingFile,
      segment: inlinePath[0],
      nextSequence,
      definitionRevision,
    });
    return scope ? { ...runAddress, scope } : undefined;
  }

  private checkoutRootOf(parentDefinition: InlineParentDefinition): string {
    return parentDefinition.sourceCheckoutRoot ?? this.deps.workspaceRoot;
  }

  private planPlacement(
    chain: { definition: PromptFile; ancestors: readonly PromptFile[] },
    base: WorkflowLineageViewAddress,
    baseDefinition: PromptFile,
    parentDefinition: InlineParentDefinition
  ): Promise<TestRunPlacement> {
    return resolveChainTestRunPlacement(chain, {
      baseDefinition,
      baseIsRun: base.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      defaultWorktree: this.deps.defaultWorktree?.(),
      checkoutRoot: this.checkoutRootOf(parentDefinition),
    });
  }

  /**
   * Where a Test run of the inline workflow at `address` would execute now,
   * for Dry Run: the same chain and the same resolution as {@link launch}, but
   * it only reads (the parent, git) and creates nothing. Undefined when no
   * Test run could be planned: the path is not committed, or the parent, the
   * wrapper or its descriptor cannot be read, or the step has started.
   */
  async planTestRunPlacement(
    address: Extract<WorkflowViewAddress, { kind: "inline" }>
  ): Promise<TestRunPlacement | undefined> {
    const { base, inlinePath } = address;
    if (!isCommittedPath(inlinePath)) return undefined;
    try {
      const { definition, parentDefinition } = await this.deps.readBase(base);
      const descriptor = await this.deps.lineages.tryReadDescriptor(
        this.deps.workspaceRoot,
        base.workflowKey
      );
      if (!descriptor || descriptor.testRunOf) return undefined;
      const chain = materializeInlineChain(
        definition,
        inlinePath,
        descriptor.workflowName
      );
      if (hasStarted(chain.levelOneWrapper)) return undefined;
      return await this.planPlacement(
        chain,
        base,
        definition,
        parentDefinition
      );
    } catch (error) {
      Log.debug(
        `[InlineTestRunLauncher] no Test run placement to plan: ${getErrorMessage(error)}`
      );
      return undefined;
    }
  }

  /**
   * Decide where the test's root runs (I11) and write it onto a copy of the
   * materialized definition, so the test creates its worktree under its own
   * run identity and the parent's checkout is never involved.
   */
  private async placeTest(
    chain: { definition: PromptFile; ancestors: readonly PromptFile[] },
    base: WorkflowLineageViewAddress,
    baseDefinition: PromptFile,
    parentDefinition: InlineParentDefinition,
    request: InlineTestRunRequest
  ): Promise<PromptFile> {
    const checkoutRoot = this.checkoutRootOf(parentDefinition);
    const placement = await this.planPlacement(
      chain,
      base,
      baseDefinition,
      parentDefinition
    );
    if (placement.kind === TEST_RUN_PLACEMENT_KINDS.ISOLATED) {
      return { ...chain.definition, worktree: placement.worktree };
    }
    if (placement.kind === TEST_RUN_PLACEMENT_KINDS.UNRESOLVABLE) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.BASE_UNRESOLVABLE,
        `This inline workflow cannot be test-run: its worktree would start from "${placement.base}", which does not resolve in ${checkoutRoot} (${placement.detail}).`
      );
    }
    const confirmed = await request.confirmWorkspaceCheckout?.({
      checkoutRoot: this.deps.workspaceRoot,
      why: placement.why,
    });
    if (!confirmed) {
      throw refusal(
        INLINE_TEST_RUN_REFUSAL_REASONS.CHECKOUT_NOT_CONFIRMED,
        `This Test run would run in the workspace checkout (${this.deps.workspaceRoot}) because ${placement.why}, and that was not confirmed.`
      );
    }
    // Explicit, so the test never resolves `defaults.worktree` instead.
    return { ...chain.definition, worktree: false };
  }

  /** Steps that read the parent's output cannot be served; say so before launching. */
  private assertParentReadsAcknowledged(
    definition: PromptFile,
    request: InlineTestRunRequest
  ): void {
    const found = findParentOutputReads(definition);
    if (found.length === 0 || request.acknowledgeParentOutputReads) return;
    const details = found.flatMap(({ label, reads }) =>
      reads.map((read) => `${label}: ${read}`)
    );
    throw new InlineTestRunNeedsConfirmationError(
      INLINE_TEST_RUN_CONFIRMATION_KINDS.PARENT_OUTPUT_READS,
      `${found.length === 1 ? "A step reads" : `${found.length} steps read`} the parent workflow's output. ` +
        "A Test run runs on its own, with no parent run to read from, so " +
        `${found.length === 1 ? "that step fails" : "those steps fail"} when ${found.length === 1 ? "it reaches" : "they reach"} the read. Run the test anyway?`,
      details
    );
  }

  /** Every segment must name a wrapper the parent holds; a pending one is not there yet. */
  private assertCommittedPath(path: InlinePath): void {
    if (!isCommittedPath(path)) {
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
    referenceParent?: ChildRunLaunchContext["referenceParent"];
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
      // Every launch in the test tree stays isolated (I11).
      testIsolation: true,
      // Not `parentRun`: the test is nobody's child.
      ...(input.referenceParent
        ? { referenceParent: input.referenceParent }
        : {}),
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
