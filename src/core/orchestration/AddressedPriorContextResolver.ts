import * as fs from "fs";
import * as path from "path";
import {
  isParentPriorContext,
  isPriorContextRunSource,
  type ParentPriorContextSelector,
  type PriorContext,
  type PriorContextRunSource,
  type RunRef,
  type WorkflowKey,
  type WorkflowRunAddress,
  type WorkflowStep,
} from "../../types/CtrlYokeTypes";
import type {
  ChildRunLaunchContext,
  ParentLaunchScope,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import type { PriorContextItem } from "../HarnessIntegration";
import type { PriorContextRequest } from "../../utils/PriorContextMerge";
import {
  PARENT_OUTPUT_INDEX_ERROR_NONE_TEMPLATE,
  PARENT_OUTPUT_INDEX_ERROR_TEMPLATE,
  PARENT_OUTPUT_PARENTLESS_MESSAGE,
  PARENT_OUTPUT_UNAVAILABLE_MESSAGE,
  PRIOR_CONTEXT_DETAILS,
  PRIOR_CONTEXT_TEST_LINEAGE_MESSAGE,
  type PriorContextDetail,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { tracedAwait } from "../../utils/TracedAwait";
import { relativePathEscapes } from "../../utils/PathSecurity";
import {
  RunOutputResolver,
  type RunOutputProjectionOptions,
  type RunReadCutoff,
} from "./RunOutputResolver";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { readVerifiedLaunchContext } from "./RunLaunchContextReader";
import {
  matchRunSelector,
  matchWorkflowSelector,
  RUN_SELECTOR_MATCH_KINDS,
  WORKFLOW_SELECTOR_MATCH_KINDS,
  type WorkflowLineageLookup,
} from "./WorkflowRunSelector";

export interface PriorContextResolverOptions {
  readonly workspaceRoot?: string;
  readonly historyFilePath?: string;
  readonly outputResolver: RunOutputResolver;
  readonly projectionOptions?: Omit<
    RunOutputProjectionOptions,
    "workspaceRoot"
  >;
}

/**
 * Build the timeline-backed prior-context callback shared by live execution
 * and dry-run preview. An absent root or history path means there is no run
 * history to resolve yet, which is a valid preview state.
 */
export function createPriorContextResolver({
  workspaceRoot,
  historyFilePath,
  outputResolver,
  projectionOptions,
}: PriorContextResolverOptions): (
  contexts: readonly PriorContextRequest[],
  allPrompts: readonly WorkflowStep[],
  groupStartBoundary: number
) => Promise<PriorContextItem[]> {
  return async (contexts, allPrompts, groupStartBoundary) => {
    if (!workspaceRoot || !historyFilePath) {
      return [];
    }
    // Traced as a whole so a hang anywhere before or inside the `$parent:`
    // read is named even when it never reaches resolveParent's own lines.
    return tracedAwait(TRACE_SCOPE, "resolve prior context", () =>
      new AddressedPriorContextResolver(
        workspaceRoot,
        outputResolver,
        {
          workspaceRoot,
          ...projectionOptions,
        },
        undefined,
        historyFilePath
      ).resolve(contexts, (sameRunContexts) =>
        tracedAwait(TRACE_SCOPE, "resolve same-run prior context", () =>
          outputResolver.resolvePriorContextItems(
            historyFilePath,
            sameRunContexts,
            allPrompts,
            groupStartBoundary,
            { workspaceRoot, ...projectionOptions }
          )
        )
      )
    );
  };
}

/**
 * Resolves another run's prior context without accepting a caller path.
 * A source must be a real, terminal run under this workspace's `.runs` root;
 * drafts, symlinks, missing runs, and live runs are never imported.
 */
export class AddressedPriorContextResolver {
  constructor(
    private readonly workspaceRoot: string,
    private readonly outputResolver: RunOutputResolver,
    private readonly projectionOptions: RunOutputProjectionOptions = {
      workspaceRoot,
    },
    private readonly lineages: WorkflowLineageLookup = new WorkflowLineageRepository(),
    /**
     * Manifest of the run whose prompt is being prepared. A `{ parent }`
     * request reads its parent through this run's own recorded launch
     * context, never through a caller-supplied address.
     */
    private readonly ownManifestPath?: string
  ) {}

  async resolve(
    contexts: readonly PriorContextRequest[],
    resolveSameRun: (
      contexts: readonly PriorContextRequest[]
    ) => Promise<PriorContextItem[]>
  ): Promise<PriorContextItem[]> {
    const local: PriorContextRequest[] = [];
    const parent: {
      selector: ParentPriorContextSelector;
      detail: PriorContextDetail;
    }[] = [];
    const addressed: {
      source: PriorContextRunSource;
      detail: PriorContextDetail;
    }[] = [];
    for (const request of contexts) {
      const selection =
        typeof request === "object" &&
        !Array.isArray(request) &&
        "context" in request
          ? request
          : undefined;
      const context = selection ? selection.context : (request as PriorContext);
      const detail = selection?.detail ?? PRIOR_CONTEXT_DETAILS.FULL;
      if (isParentPriorContext(context)) {
        parent.push({ selector: context.parent, detail });
        continue;
      }
      if (isPriorContextRunSource(context))
        addressed.push({ source: context, detail });
      else local.push(request);
    }

    // Resolved first: a parent read that cannot be satisfied fails the step
    // before any of its other context is read.
    const parentItems =
      parent.length > 0
        ? await tracedAwait(TRACE_SCOPE, "resolveParent", () =>
            this.resolveParent(parent)
          )
        : [];
    const items = local.length > 0 ? await resolveSameRun(local) : [];
    items.push(...parentItems);
    for (const { source, detail } of addressed) {
      const address = await this.resolveSource(source);
      await this.assertAuthorizedRun(address, true);
      items.push(
        ...(
          await this.outputResolver.resolveAllPriorContextItems(
            WorkflowPaths.manifestPath(
              this.workspaceRoot,
              address.workflowKey,
              address.runRef
            ),
            this.projectionOptions,
            detail
          )
        ).map((item) => ({ ...item, importedRun: true }))
      );
    }
    return items;
  }

  /**
   * Read the immediate parent as the launching step saw it. The parent of a
   * child published under its parent run is the run its own path sits under;
   * a legacy child lineage's is the run its manifest names in `parentRun`.
   * What is visible is
   * the `launchContext.parentScope` recorded when the launch happened, so a
   * continuation after the parent grew or was rewound sees the launch-time
   * view. A run with no verifiable scope fails; it never reads the parent's
   * latest state.
   */
  private async resolveParent(
    requests: readonly {
      selector: ParentPriorContextSelector;
      detail: PriorContextDetail;
    }[]
  ): Promise<PriorContextItem[]> {
    if (!this.ownManifestPath) {
      throw new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE);
    }
    let ownManifest;
    try {
      const ownManifestPath = this.ownManifestPath;
      ownManifest = await tracedAwait(TRACE_SCOPE, "read own manifest", () =>
        this.outputResolver.getManifest(ownManifestPath)
      );
    } catch {
      throw new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE);
    }
    // The manifest is writable by the harness, so the scope is read only
    // through the verified launch context: a forged one is no scope.
    const ownManifestPath = this.ownManifestPath;
    const ownAddress = WorkflowPaths.parseRunAddressFromWorkingFile(
      this.workspaceRoot,
      path.join(path.dirname(ownManifestPath), WorkflowPaths.WORKING_FILE_NAME)
    );
    // The path is the link: a relocated child records no `parentRun`.
    const pathParent = ownAddress?.child
      ? WorkflowPaths.parentLinkOf(ownAddress)
      : undefined;
    const { context: launchContext } = await tracedAwait(
      TRACE_SCOPE,
      "read verified launch context",
      () =>
        readVerifiedLaunchContext(
          ownManifestPath,
          pathParent ? { ...ownManifest, parentRun: pathParent } : ownManifest
        )
    );
    let parentRun: RunAddress | undefined;
    if (ownAddress?.child) {
      parentRun = WorkflowPaths.parentAddressOf(ownAddress);
    } else if (ownManifest.parentRun) {
      // A legacy child lineage never had a child run for a parent.
      if (ownManifest.parentRun.child) {
        throw new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE);
      }
      parentRun = {
        workflowKey: ownManifest.parentRun.workflowKey,
        runRef: ownManifest.parentRun.runRef,
      };
    }
    const source = await tracedAwait(TRACE_SCOPE, "resolve parent source", () =>
      this.resolveParentSource(parentRun, launchContext)
    );
    const { address, scope } = source;

    const invalid = requests.flatMap(({ selector }) =>
      Array.isArray(selector)
        ? selector.filter(
            (number) => number < 1 || number > scope.queueBoundary
          )
        : []
    );
    if (invalid.length > 0) {
      const numbers = [...new Set(invalid)].sort((a, b) => a - b).join(", ");
      throw new Error(
        (scope.queueBoundary === 0
          ? PARENT_OUTPUT_INDEX_ERROR_NONE_TEMPLATE
          : PARENT_OUTPUT_INDEX_ERROR_TEMPLATE
        )
          .replace("{numbers}", numbers)
          .replace("{visible}", String(scope.queueBoundary))
      );
    }

    const parentManifestPath = WorkflowPaths.runAddressManifestPath(
      this.workspaceRoot,
      address
    );
    try {
      await tracedAwait(TRACE_SCOPE, "authorize parent run", () =>
        this.assertAuthorizedRun(address, false)
      );
      const parentManifest = await tracedAwait(
        TRACE_SCOPE,
        "read parent manifest",
        () => this.outputResolver.getManifest(parentManifestPath)
      );
      // A timeline shorter than the recorded cutoff is not the run that was
      // launched from.
      if (parentManifest.nextSequence - 1 < scope.timelineCutoff) {
        throw new Error("unverifiable");
      }
    } catch {
      throw new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE);
    }

    const cutoff: RunReadCutoff = {
      maxSequence: scope.timelineCutoff,
      maxDefinitionRevision: scope.definitionRevision,
      finalStepPassesVisible: scope.finalStepPassesVisible,
    };
    const items = await tracedAwait(
      TRACE_SCOPE,
      "resolve parent prior-context items",
      () =>
        this.outputResolver.resolvePriorContextItems(
          parentManifestPath,
          requests.map(({ selector, detail }) => ({
            context: selector,
            detail,
          })),
          [],
          scope.queueBoundary,
          this.projectionOptions,
          undefined,
          cutoff
        )
    );
    return items.map((item) => ({
      ...item,
      importedRun: true,
      fromParent: true,
    }));
  }

  /**
   * The run a `{ parent }` read serves from and what it may see. A child reads
   * its `parentRun` through its launch-time `parentScope`. A Test run has no
   * parent run; only its lineage being a test lineage entitles it to the
   * `referenceParent` its verified launch context recorded (I9 on I4). Every
   * other run without a parent is parentless, and one with no verifiable scope
   * is unavailable.
   */
  private async resolveParentSource(
    parentRun: RunAddress | undefined,
    launchContext: ChildRunLaunchContext | undefined
  ): Promise<{ address: RunAddress; scope: ParentLaunchScope }> {
    if (parentRun) {
      const scope = launchContext?.parentScope;
      if (!scope) throw new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE);
      return { address: parentRun, scope };
    }
    const reference = launchContext?.referenceParent;
    if (!reference || !(await this.ownLineageIsTestRun())) {
      throw new Error(PARENT_OUTPUT_PARENTLESS_MESSAGE);
    }
    return {
      address: { workflowKey: reference.workflowKey, runRef: reference.runRef },
      scope: reference.scope,
    };
  }

  /** Whether this run's own lineage is a Test run's (descriptor `testRunOf`). */
  private async ownLineageIsTestRun(): Promise<boolean> {
    const own = this.ownManifestPath
      ? WorkflowPaths.parseRunArtifactPath(
          this.workspaceRoot,
          this.ownManifestPath
        )
      : undefined;
    if (!own) return false;
    const descriptor = await this.lineages.tryReadDescriptor(
      this.workspaceRoot,
      own.workflowKey
    );
    return Boolean(descriptor?.testRunOf);
  }

  /**
   * Turn a typed source into one run's address. Messages name only the
   * selector and lineage keys the author can already see, never a path.
   */
  private async resolveSource(
    source: PriorContextRunSource
  ): Promise<WorkflowRunAddress> {
    const match = await matchWorkflowSelector(
      this.workspaceRoot,
      this.lineages,
      source.workflow
    );
    if (match.kind === WORKFLOW_SELECTOR_MATCH_KINDS.AMBIGUOUS) {
      throw new Error(
        `Prior-context workflow "${source.workflow}" matches more than one workflow (${match.workflowKeys.join(", ")}); use its workflow key instead`
      );
    }
    if (match.kind === WORKFLOW_SELECTOR_MATCH_KINDS.NOT_FOUND) {
      throw new Error(
        `Prior-context workflow "${source.workflow}" was not found in this workspace`
      );
    }

    const descriptor = await this.lineages.tryReadDescriptor(
      this.workspaceRoot,
      match.workflowKey
    );
    if (descriptor?.testRunOf) {
      throw new Error(PRIOR_CONTEXT_TEST_LINEAGE_MESSAGE);
    }

    const runs = await this.readRuns(match.workflowKey);
    if (source.run === undefined) {
      const latest = runs.find((run) => run.completedAt !== undefined);
      if (!latest) {
        throw new Error(
          `Prior-context workflow "${source.workflow}" has no completed run`
        );
      }
      return { workflowKey: match.workflowKey, runRef: latest.runRef };
    }

    const runMatch = matchRunSelector(runs, source.run);
    if (runMatch.kind === RUN_SELECTOR_MATCH_KINDS.FOUND) {
      return { workflowKey: match.workflowKey, runRef: runMatch.run.runRef };
    }
    throw new Error(
      runMatch.kind === RUN_SELECTOR_MATCH_KINDS.AMBIGUOUS
        ? `Prior-context run ${source.run} is ambiguous in workflow "${source.workflow}"; use its run reference instead`
        : `Prior-context run ${source.run} was not found in workflow "${source.workflow}"`
    );
  }

  /** A lineage's readable runs, newest first; unreadable manifests are skipped. */
  private async readRuns(
    workflowKey: WorkflowKey
  ): Promise<{ runRef: RunRef; runId: number; completedAt?: number }[]> {
    const runRefs = await this.lineages.listRunRefs(
      this.workspaceRoot,
      workflowKey
    );
    const runs = await Promise.all(
      runRefs.map(async (runRef) => {
        try {
          const manifest = await this.outputResolver.getManifest(
            WorkflowPaths.manifestPath(this.workspaceRoot, workflowKey, runRef)
          );
          return {
            runRef,
            runId: manifest.runId,
            completedAt: manifest.completedAt,
          };
        } catch {
          return undefined;
        }
      })
    );
    return runs.filter((run) => run !== undefined);
  }

  /**
   * Check that an address names a real run directory under this workspace's
   * `.runs` root. An imported source must also be terminal; a parent read
   * (launch-authorized, bounded by its recorded cutoff) may be live.
   */
  private async assertAuthorizedRun(
    address: RunAddress,
    requireTerminal: boolean
  ): Promise<void> {
    try {
      WorkflowPaths.assertValidWorkflowKey(address.workflowKey);
      WorkflowPaths.assertValidRunRef(address.runRef);
      const root = await fs.promises.realpath(
        WorkflowPaths.runsRoot(this.workspaceRoot)
      );
      const runDir = WorkflowPaths.runAddressDir(this.workspaceRoot, address);
      const [runStat, realRunDir, manifest] = await Promise.all([
        fs.promises.lstat(runDir),
        fs.promises.realpath(runDir),
        this.outputResolver.getManifest(
          WorkflowPaths.runAddressManifestPath(this.workspaceRoot, address)
        ),
      ]);
      if (
        !runStat.isDirectory() ||
        runStat.isSymbolicLink() ||
        !isContained(realRunDir, root) ||
        (requireTerminal && !manifest.completedAt)
      ) {
        throw new Error("unavailable");
      }
    } catch {
      // Do not expose workspace paths or filesystem details to prompts/webviews.
      throw new Error(
        "The selected prior-context run is unavailable, deleted, or not yet complete"
      );
    }
  }
}

/** Log scope of the `$parent:` resolution path (see `tracedAwait`). */
const TRACE_SCOPE = "AddressedPriorContextResolver";

function isContained(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || !relativePathEscapes(relative);
}
