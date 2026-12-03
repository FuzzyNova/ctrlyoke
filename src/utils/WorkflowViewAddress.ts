import { inlinePathKey } from "./InlinePath";
import {
  childPathKey,
  parseChildRunSegment,
  childRunLevelsKey,
  parseChildRunLevels,
} from "./ChildRunSelector";
export { childPathKey } from "./ChildRunSelector";
import type { ChildRunAddress, ChildRunPath } from "../types/SubWorkflowTypes";
import type {
  WorkflowLineageViewAddress,
  WorkflowRunAddress,
  WorkflowViewAddress,
} from "../types/CtrlYokeTypes";
import {
  INLINE_PROJECTION_NOT_AVAILABLE,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../types/DashboardConstants";

/**
 * True when both addresses name the same draft, the same run, or the same
 * inline definition under the same base. Shared by the extension host and the
 * webview, so it stays free of Node and VS Code.
 */
export function sameViewAddress(
  a: WorkflowViewAddress | null | undefined,
  b: WorkflowViewAddress | null | undefined
): boolean {
  if (!a || !b) return false;
  if (a.workflowKey !== b.workflowKey || a.kind !== b.kind) return false;
  if (a.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
    return (
      b.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE &&
      sameViewAddress(a.base, b.base) &&
      a.inlinePath.length === b.inlinePath.length &&
      a.inlinePath.every((segment, index) => segment === b.inlinePath[index]) &&
      childRunLevelsKey(a.levels) === childRunLevelsKey(b.levels)
    );
  }
  return (
    a.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
    (b.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
      a.runRef === b.runRef &&
      childPathKey(a.child) === childPathKey(b.child))
  );
}

/** A stable key for a child path; the empty string for a top-level run. */
/** A well-formed child path received from a client, or undefined. */
export function parseClientChildPath(value: unknown): ChildRunPath | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const entries = value.map((entry: unknown) => {
    const candidate = entry as { segment?: unknown; attempt?: unknown };
    return typeof candidate?.segment === "string" &&
      parseChildRunSegment(candidate.segment) &&
      typeof candidate.attempt === "number" &&
      Number.isSafeInteger(candidate.attempt) &&
      candidate.attempt > 0
      ? { segment: candidate.segment, attempt: candidate.attempt }
      : undefined;
  });
  return entries.every((entry) => entry !== undefined)
    ? (entries as ChildRunPath)
    : undefined;
}

/** True for the draft and run arms: an address that names a lineage file on disk. */
export function isLineageViewAddress(
  address: WorkflowViewAddress
): address is WorkflowLineageViewAddress {
  return address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE;
}

/** The one error every unsupported inline-projection operation refuses with. */
export function inlineProjectionRefusal(operation: string): Error {
  return new Error(`${INLINE_PROJECTION_NOT_AVAILABLE}: ${operation}`);
}

/**
 * Narrow to a draft/run address, refusing an inline projection. An INLINE
 * address must never resolve to its base's file, so every path resolver that
 * cannot serve a projection goes through this rather than assuming "not draft
 * means run".
 */
export function requireLineageViewAddress(
  address: WorkflowViewAddress
): WorkflowLineageViewAddress {
  if (!isLineageViewAddress(address)) {
    throw inlineProjectionRefusal("view address");
  }
  return address;
}

/** A short log/error label for an address; an inline address names its base and path. */
export function describeViewAddress(
  address: WorkflowViewAddress | null | undefined
): string {
  if (!address) return "(none)";
  switch (address.kind) {
    case WORKFLOW_VIEW_ADDRESS_KIND.RUN:
      return address.child?.length
        ? `${address.workflowKey}/${address.runRef}/${childPathKey(address.child)}`
        : `${address.workflowKey}/${address.runRef}`;
    case WORKFLOW_VIEW_ADDRESS_KIND.DRAFT:
      return `${address.workflowKey}/draft`;
    case WORKFLOW_VIEW_ADDRESS_KIND.INLINE:
      return `${describeViewAddress(address.base)}#${inlinePathKey(address.inlinePath)}${childRunLevelsKey(address.levels) ? `?levels=${childRunLevelsKey(address.levels)}` : ""}`;
  }
}

/**
 * Validate a view address received from a client as a draft or run address.
 * The INLINE arm is refused here: only the host opens a projection, so a client
 * can never name one in `LOAD_RUN_VIEW`. `READY` may remember one
 * ({@link parseClientViewAddress}); the host reopens its chain from the base.
 */
export function parseClientLineageViewAddress(
  value: unknown
): WorkflowLineageViewAddress | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as {
    workflowKey?: unknown;
    kind?: unknown;
    runRef?: unknown;
    child?: unknown;
  };
  if (typeof candidate.workflowKey !== "string") return undefined;
  if (candidate.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT) {
    return value as WorkflowLineageViewAddress;
  }
  if (
    candidate.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
    typeof candidate.runRef === "string"
  ) {
    // `child` is optional and tolerated when absent; a malformed one is
    // refused rather than read as the root run.
    if (candidate.child === undefined) {
      return value as WorkflowLineageViewAddress;
    }
    if (candidate.child === null) {
      // Rebuild without the key: readers test `child !== undefined`.
      return {
        workflowKey:
          candidate.workflowKey as WorkflowLineageViewAddress["workflowKey"],
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: candidate.runRef as WorkflowRunAddress["runRef"],
      };
    }
    const child = parseClientChildPath(candidate.child);
    return child
      ? {
          workflowKey:
            candidate.workflowKey as WorkflowLineageViewAddress["workflowKey"],
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: candidate.runRef as WorkflowRunAddress["runRef"],
          child,
        }
      : undefined;
  }
  return undefined;
}

/** Validate a `{ workflowKey, runRef }` pair received from a client. */
export function parseClientRunAddress(
  value: unknown
): WorkflowRunAddress | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as { workflowKey?: unknown; runRef?: unknown };
  return typeof candidate.workflowKey === "string" &&
    candidate.workflowKey.length > 0 &&
    typeof candidate.runRef === "string" &&
    candidate.runRef.length > 0
    ? {
        workflowKey: candidate.workflowKey as WorkflowRunAddress["workflowKey"],
        runRef: candidate.runRef as WorkflowRunAddress["runRef"],
      }
    : undefined;
}

/** Validate a child run's directory address (`{ workflowKey, runRef, child }`) received from a client. */
export function parseClientChildRunAddress(
  value: unknown
): ChildRunAddress | undefined {
  const root = parseClientRunAddress(value);
  const child = parseClientChildPath((value as { child?: unknown }).child);
  // `parseClientChildPath` refuses an empty path, so the tuple's head exists.
  return root && child
    ? { ...root, child: child as ChildRunAddress["child"] }
    : undefined;
}

/**
 * Validate a view address received from a client, accepting an INLINE address
 * whose base is a valid draft/run address and whose path is a non-empty list
 * of non-empty segments. Only a message that legitimately names the client's
 * own projection (opening one level deeper) may use this.
 */
export function parseClientViewAddress(
  value: unknown
): WorkflowViewAddress | undefined {
  const lineage = parseClientLineageViewAddress(value);
  if (lineage) return lineage;
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as {
    workflowKey?: unknown;
    kind?: unknown;
    base?: unknown;
    inlinePath?: unknown;
    levels?: unknown;
  };
  if (candidate.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) return undefined;
  const base = parseClientLineageViewAddress(candidate.base);
  if (
    !base ||
    candidate.workflowKey !== base.workflowKey ||
    !Array.isArray(candidate.inlinePath) ||
    candidate.inlinePath.length === 0 ||
    !candidate.inlinePath.every(
      (segment) => typeof segment === "string" && segment.length > 0
    )
  ) {
    return undefined;
  }
  let levels: import("./ChildRunSelector").ChildRunLevelSelection[] | undefined;
  if (candidate.levels !== undefined) {
    if (
      base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
      !Array.isArray(candidate.levels) ||
      candidate.levels.length !== candidate.inlinePath.length ||
      !candidate.levels.every(
        (level: unknown) =>
          typeof level === "object" &&
          level !== null &&
          !Array.isArray(level) &&
          Object.keys(level).every((key) => key === "pass" || key === "attempt")
      )
    )
      return undefined;
    const raw = candidate.levels as { pass?: unknown; attempt?: unknown }[];
    if (
      !raw.every(
        ({ pass, attempt }) =>
          (pass === undefined || typeof pass === "number") &&
          (attempt === undefined || typeof attempt === "number")
      )
    )
      return undefined;
    levels = parseChildRunLevels(
      raw
        .map(
          ({ pass, attempt }) =>
            `${pass ?? ""}${attempt === undefined ? "" : `#${attempt}`}`
        )
        .join("/"),
      candidate.inlinePath as string[]
    );
    if (!levels) return undefined;
  }
  return {
    workflowKey: base.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base,
    inlinePath: [...(candidate.inlinePath as string[])],
    ...(levels ? { levels } : {}),
  };
}

/** True when a client message targets an inline projection through `address`, `source`, or `mutation.address`. */
export function messageNamesInlineAddress(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  const { address, mutation, source } = message as {
    source?: { kind?: unknown } | null;
    address?: { kind?: unknown } | null;
    mutation?: { address?: { kind?: unknown } | null } | null;
  };
  return (
    address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE ||
    source?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE ||
    mutation?.address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
  );
}

/** True when a client message names a child run through `address`, `source`, or `mutation.address`. */
export function messageNamesChildRunAddress(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  const { address, mutation, source } = message as {
    source?: { child?: unknown } | null;
    address?: { child?: unknown } | null;
    mutation?: { address?: { child?: unknown } | null } | null;
  };
  return [address, source, mutation?.address].some(
    (candidate) => candidate?.child !== undefined && candidate.child !== null
  );
}
