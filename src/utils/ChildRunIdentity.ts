import { STEP_KEY_FORMAT } from "../types/DashboardConstants";
import type {
  SubWorkflowOutput,
  SubWorkflowRuntimeMetadata,
} from "../types/CtrlYokeTypes";
import type { RunAddress } from "../types/SubWorkflowTypes";
import {
  formatChildRunSegment,
  formatChildRunSelector,
} from "./ChildRunSelector";

// Node-free, so the dashboard resolves a step's child run with the host's own
// logic instead of a copy.

/** Resolve the child recorded by a step, including legacy lineage links. */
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
  if (runtime?.childWorkflowKey && runtime.childRunRef)
    return {
      workflowKey: runtime.childWorkflowKey,
      runRef: runtime.childRunRef,
    };
  return undefined;
}

/** Whether a step's runtime records a child run (relocated or legacy). */
export function hasRecordedChildRun(
  runtime: SubWorkflowRuntimeMetadata | undefined
): boolean {
  return (
    runtime?.childRun !== undefined ||
    Object.keys(runtime?.childRunsByPass ?? {}).length > 0 ||
    runtime?.childRunRef !== undefined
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
 * them: the child selector for a recorded `childRun`/`childRunsByPass`, else
 * the legacy `childRunRef`. A finalStep slot reads its latest pass.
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
  return runtime?.childRunRef;
}

/** The settlement's side of {@link runtimeChildKey}. */
export function settlementChildKey(
  output: Pick<SubWorkflowOutput, "child" | "childRunRef">
): string | undefined {
  return output.child
    ? formatChildRunSelector([output.child])
    : output.childRunRef;
}

/** A settlement written for a step that failed before any child run existed. */
export function hasNoChildRun(output: SubWorkflowOutput): boolean {
  return (
    !output.child &&
    (output.childWorkflowKey === undefined || output.childRunRef === undefined)
  );
}

/** Format a run address for diagnostic messages. */
export function describeRunAddress(address: RunAddress): string {
  return `${address.workflowKey}/${address.runRef}${address.child ? `/${formatChildRunSelector(address.child)}` : ""}`;
}
