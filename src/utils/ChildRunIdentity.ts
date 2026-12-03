import { STEP_KEY_FORMAT } from "../types/DashboardConstants";
import type {
  SubWorkflowOutput,
  SubWorkflowRuntimeMetadata,
} from "../types/CtrlYokeTypes";
import type {
  ChildRunAddress,
  ChildRunPathEntry,
  RunAddress,
} from "../types/SubWorkflowTypes";
import {
  formatChildRunSegment,
  formatChildRunSelector,
} from "./ChildRunSelector";

// Node-free, so the dashboard resolves a step's child run with the host's own
// logic instead of a copy.

/** Resolve the child recorded by a step. */
export function childRunAddressOf(
  runtime: SubWorkflowRuntimeMetadata | undefined,
  parentAddress: RunAddress,
  pass?: number
): RunAddress | undefined {
  const record =
    pass === undefined ? runtime?.childRun : runtime?.childRunsByPass?.[pass];
  const stepId =
    pass === undefined ? runtime?.stepId : STEP_KEY_FORMAT.FINAL_STEP;
  if (record && stepId) {
    const entry = {
      segment: formatChildRunSegment(stepId, pass),
      attempt: record.attempt,
    };
    return { ...parentAddress, child: [...(parentAddress.child ?? []), entry] };
  }
  return undefined;
}

/** Whether a step's runtime records a child run. */
export function hasRecordedChildRun(
  runtime: SubWorkflowRuntimeMetadata | undefined
): boolean {
  return (
    runtime?.childRun !== undefined ||
    Object.keys(runtime?.childRunsByPass ?? {}).length > 0
  );
}

/** The highest pass a finalStep slot recorded a child for. */
export function latestChildPass(
  runtime: SubWorkflowRuntimeMetadata | undefined
): number | undefined {
  const passes = Object.keys(runtime?.childRunsByPass ?? {})
    .map(Number)
    .filter((pass) => Number.isSafeInteger(pass) && pass > 0);
  return passes.length ? Math.max(...passes) : undefined;
}

/**
 * The identity a step's runtime and a settlement share, so a surface can pair
 * them: the child selector for a recorded `childRun`/`childRunsByPass`. A
 * finalStep slot reads its latest pass.
 */
export function runtimeChildKey(
  runtime: SubWorkflowRuntimeMetadata | undefined,
  pass?: number
): string | undefined {
  const effectivePass =
    pass ?? (runtime?.childRun ? undefined : latestChildPass(runtime));
  const record =
    effectivePass === undefined
      ? runtime?.childRun
      : runtime?.childRunsByPass?.[effectivePass];
  const stepId =
    effectivePass === undefined ? runtime?.stepId : STEP_KEY_FORMAT.FINAL_STEP;
  if (record && stepId)
    return formatChildRunSelector([
      {
        segment: formatChildRunSegment(stepId, effectivePass),
        attempt: record.attempt,
      },
    ]);
  return undefined;
}

/** The settlement's side of {@link runtimeChildKey}. */
export function settlementChildKey(
  output: Pick<SubWorkflowOutput, "child">
): string | undefined {
  return output.child
    ? childAttemptKey(output.child.segment, output.child.attempt)
    : undefined;
}

/** The shared selector for a known child attempt. */
export function childAttemptKey(segment: string, attempt: number): string {
  return formatChildRunSelector([{ segment, attempt }]);
}

/** A settlement written for a step that failed before any child run existed. */
export function hasNoChildRun(output: SubWorkflowOutput): boolean {
  return !output.child;
}

/** Format a run address for diagnostic messages. */
export function describeRunAddress(address: RunAddress): string {
  return `${address.workflowKey}/${address.runRef}${address.child ? `/${formatChildRunSelector(address.child)}` : ""}`;
}

/** A child address under `root` for a non-empty child path. */
export function childAddressOf(
  root: Pick<RunAddress, "workflowKey" | "runRef">,
  entries: readonly ChildRunPathEntry[]
): ChildRunAddress {
  const [first, ...rest] = entries;
  if (!first) throw new Error("Child run path must not be empty");
  return {
    workflowKey: root.workflowKey,
    runRef: root.runRef,
    child: [first, ...rest],
  };
}

/** The attempt `entry` of a step in `parent` (a root run or a child run). */
export function childAddressBelow(
  parent: RunAddress,
  entry: ChildRunPathEntry
): ChildRunAddress {
  return childAddressOf(parent, [...(parent.child ?? []), entry]);
}

/**
 * Whether `address` is `ancestor` itself or a run beneath it in the same tree
 * (`ancestor`'s child path is a prefix of `address`'s).
 */
export function isRunAddressWithin(
  address: RunAddress,
  ancestor: RunAddress
): boolean {
  const ancestorChild = ancestor.child ?? [];
  const child = address.child ?? [];
  return (
    address.workflowKey === ancestor.workflowKey &&
    address.runRef === ancestor.runRef &&
    child.length >= ancestorChild.length &&
    ancestorChild.every(
      (entry, index) =>
        entry.segment === child[index].segment &&
        entry.attempt === child[index].attempt
    )
  );
}

/** Whether two run addresses name the same run (same root and same child path). */
export function isSameRunAddress(left: RunAddress, right: RunAddress): boolean {
  return (
    isRunAddressWithin(left, right) &&
    (left.child ?? []).length === (right.child ?? []).length
  );
}
