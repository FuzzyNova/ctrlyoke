import type {
  InlinePath,
  WorkflowKey,
  WorkflowLineageDescriptor,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type { RunSummary } from "../../types/WorkflowTimelineTypes";
import type {
  InlineTestRunBadge,
  InlineTestRunBadgeRun,
  InlineTestRunEntry,
} from "../../types/WebviewMessageTypes";
import { inlinePathKey, parseInlinePathKey } from "../../utils/InlinePath";
import { TEST_RUN_LABEL, testRunCrumbLabel } from "../../utils/TestRunLabels";

/** What the Test run views read; the orchestrator supplies the real ones. */
export interface InlineTestRunViewsDeps {
  tryReadDescriptor(
    workflowKey: WorkflowKey
  ): Promise<WorkflowLineageDescriptor | undefined>;
  /** A lineage's runs, newest first. */
  getRunSummaries(workflowKey: WorkflowKey): Promise<RunSummary[]>;
  /**
   * Whether a live runner holds the lineage's lock. A launched test holds it
   * from its reservation, before its first run file says it is running.
   */
  holdsRunnerLock(workflowKey: WorkflowKey): Promise<boolean>;
}

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

function baseOf(address: WorkflowViewAddress): WorkflowLineageViewAddress {
  return address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    ? address.base
    : address;
}

function pathOf(address: WorkflowViewAddress): InlinePath {
  return address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    ? address.inlinePath
    : [];
}

/**
 * The test lineage of `rootKey`'s inline path, when the root's index names it
 * and its back-link agrees (the same trust rule `resolveTestLineage` applies).
 */
async function readIndexedTestLineage(
  deps: InlineTestRunViewsDeps,
  rootKey: WorkflowKey,
  entryKey: string,
  testKey: WorkflowKey
): Promise<WorkflowLineageDescriptor | undefined> {
  const test = await deps.tryReadDescriptor(testKey);
  return test?.workflowKey === testKey &&
    test.testRunOf?.workflowKey === rootKey &&
    test.testRunOf.inlinePath === entryKey
    ? test
    : undefined;
}

/**
 * Whether a test lineage's latest run is live or paused. A run that is just
 * starting still reads idle while its runner lock is held; a settled one whose
 * lock lingers does not count. `undefined` when the lineage has no run.
 */
export async function readTestRunLiveness(
  deps: InlineTestRunViewsDeps,
  testKey: WorkflowKey
): Promise<
  { latest: RunSummary; executing: boolean; live: boolean } | undefined
> {
  const latest = (await deps.getRunSummaries(testKey))[0];
  if (!latest) return undefined;
  const executing = ACTIVE_EXECUTION_STATES.has(latest.executionState);
  const live =
    executing ||
    (latest.executionState === EXECUTION_STATES.IDLE &&
      (await deps.holdsRunnerLock(testKey)));
  return { latest, executing, live };
}

/**
 * Which wrapper rows of the viewed definition have a live or paused Test run
 * at or below them. A test of the viewed definition's own path is not below
 * any row of it; only paths strictly beneath count, and each shows on the row
 * for its first segment past the viewed path, so a grandchild's test bubbles
 * up to the level-1 wrapper. A row's runs are listed shallowest path first.
 */
export async function deriveInlineTestRunBadges(
  deps: InlineTestRunViewsDeps,
  viewed: WorkflowViewAddress
): Promise<InlineTestRunBadge[]> {
  const base = baseOf(viewed);
  const prefix = pathOf(viewed);
  const root = await deps.tryReadDescriptor(base.workflowKey);
  const entries = Object.entries(root?.testRunLineages ?? {});
  const byRow = new Map<string, InlineTestRunBadgeRun[]>();
  for (const [entryKey, testKey] of entries) {
    let path: InlinePath;
    try {
      path = parseInlinePathKey(entryKey);
    } catch {
      continue;
    }
    if (
      path.length <= prefix.length ||
      prefix.some((segment, index) => path[index] !== segment)
    ) {
      continue;
    }
    if (
      !(await readIndexedTestLineage(deps, base.workflowKey, entryKey, testKey))
    ) {
      continue;
    }
    const liveness = await readTestRunLiveness(deps, testKey);
    if (!liveness?.live) continue;
    const { latest, executing } = liveness;
    const row = path[prefix.length];
    const runs = byRow.get(row) ?? [];
    runs.push({
      workflowKey: testKey,
      runRef: latest.runRef,
      inlinePath: path,
      executionState: executing
        ? latest.executionState
        : EXECUTION_STATES.RUNNING,
      crumbLabel: testRunCrumbLabel(latest.runId),
    });
    byRow.set(row, runs);
  }
  return [...byRow.entries()].map(([segment, testRuns]) => ({
    segment,
    testRuns: testRuns.sort(
      (left, right) => left.inlinePath.length - right.inlinePath.length
    ),
  }));
}

/** Order-independent identity of a badge list, to skip pushing an unchanged one. */
export function inlineTestRunBadgesSignature(
  badges: readonly InlineTestRunBadge[]
): string {
  return JSON.stringify(
    [...badges]
      .sort((left, right) => left.segment.localeCompare(right.segment))
      .map((badge) => [
        badge.segment,
        badge.testRuns.map((run) => [
          run.workflowKey,
          run.runRef,
          run.executionState,
        ]),
      ])
  );
}

/** The Test runs of one inline path, newest first, each labelled for the run panel. */
export async function listInlineTestRuns(
  deps: InlineTestRunViewsDeps,
  address: InlineAddress
): Promise<{
  workflowKey?: WorkflowKey;
  descriptorRevision?: number;
  runs: InlineTestRunEntry[];
}> {
  const entryKey = inlinePathKey(address.inlinePath);
  const root = await deps.tryReadDescriptor(address.base.workflowKey);
  const testKey = Object.prototype.hasOwnProperty.call(
    root?.testRunLineages ?? {},
    entryKey
  )
    ? root?.testRunLineages?.[entryKey]
    : undefined;
  const test = testKey
    ? await readIndexedTestLineage(
        deps,
        address.base.workflowKey,
        entryKey,
        testKey
      )
    : undefined;
  if (!testKey || !test) return { runs: [] };
  const summaries = await deps.getRunSummaries(testKey);
  return {
    workflowKey: testKey,
    descriptorRevision: test.revision,
    runs: summaries.map((summary) => ({
      summary,
      label: TEST_RUN_LABEL,
      crumbLabel: testRunCrumbLabel(summary.runId),
    })),
  };
}
