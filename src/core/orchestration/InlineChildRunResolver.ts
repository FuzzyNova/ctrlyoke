import * as fs from "fs/promises";
import type {
  InlinePathSegment,
  PromptFile,
  SubWorkflowRuntimeMetadata,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_CHILD_RUN_NOTICES,
  STEP_KEY_FORMAT,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineChildRunNotice,
} from "../../types/DashboardConstants";
import type {
  ChildRunAddress,
  ChildRunPathEntry,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import { latestChildPass } from "../../utils/ChildRunIdentity";
import {
  childSegmentOfInlineSegment,
  inlineSegmentOfChildSegment,
} from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";

type InlineViewAddress = Extract<
  WorkflowViewAddress,
  { kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE }
>;
export interface ResolvedLevel {
  segment: InlinePathSegment;
  childSegment?: string;
  pass?: number;
  attempts: number[];
  passes?: number[];
  recordedAttempt?: number;
  selected?: number;
}
export interface InlineChildRunResolution {
  levels: ResolvedLevel[];
  runAddress?: ChildRunAddress;
  notice?: InlineChildRunNotice;
}

async function readRun(
  stateRoot: string,
  address: RunAddress
): Promise<PromptFile> {
  return JSON.parse(
    await fs.readFile(
      WorkflowPaths.runAddressFilePath(stateRoot, address),
      "utf8"
    )
  ) as PromptFile;
}

export async function resolve(
  stateRoot: string,
  address: InlineViewAddress
): Promise<InlineChildRunResolution> {
  const result: InlineChildRunResolution = { levels: [] };
  if (address.base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return result;
  const root = {
    workflowKey: address.workflowKey,
    runRef: address.base.runRef,
  };
  const entries: ChildRunPathEntry[] = [];
  try {
    for (const [index, segment] of address.inlinePath.entries()) {
      const parent = entries.length
        ? WorkflowPaths.childAddressOf(root, entries)
        : root;
      const file = await readRun(stateRoot, parent);
      const isFinal = segment === STEP_KEY_FORMAT.FINAL_STEP;
      const matches = isFinal
        ? []
        : (file.steps ?? []).filter(
            (step) => step._runtime?.stepId === segment
          );
      if (!isFinal && matches.length !== 1) {
        result.notice = INLINE_CHILD_RUN_NOTICES.RUN_DELETED;
        break;
      }
      const runtime = (
        isFinal ? file.finalStep?._runtime : matches[0]?._runtime
      ) as SubWorkflowRuntimeMetadata | undefined;
      const selection = address.levels?.[index];
      const pass = isFinal
        ? (selection?.pass ?? latestChildPass(runtime))
        : undefined;
      const passes = isFinal
        ? Object.keys(runtime?.childRunsByPass ?? {})
            .map(Number)
            .filter((n) => Number.isSafeInteger(n) && n > 0)
            .sort((a, b) => a - b)
        : undefined;
      const level: ResolvedLevel = {
        segment,
        attempts: [],
        ...(passes ? { passes } : {}),
        ...(pass === undefined ? {} : { pass }),
      };
      result.levels.push(level);
      if (isFinal && pass === undefined) break;
      const childSegment = childSegmentOfInlineSegment(segment, pass);
      level.childSegment = childSegment;
      // A shortened UUID must identify exactly one step in the parent.
      if (
        !isFinal &&
        inlineSegmentOfChildSegment(childSegment, file.steps ?? [])?.segment !==
          segment
      ) {
        result.notice = INLINE_CHILD_RUN_NOTICES.RUN_DELETED;
        break;
      }
      level.attempts = await WorkflowPaths.listChildAttempts(
        WorkflowPaths.runAddressDir(stateRoot, parent),
        childSegment
      );
      const record = isFinal
        ? runtime?.childRunsByPass?.[pass!]
        : runtime?.childRun;
      level.recordedAttempt = record?.attempt;
      if (isFinal && selection?.pass !== undefined && !record) break;
      const fallback =
        record && level.attempts.includes(record.attempt)
          ? record.attempt
          : undefined;
      if (
        selection?.attempt !== undefined &&
        !level.attempts.includes(selection.attempt)
      ) {
        result.notice =
          fallback === undefined
            ? INLINE_CHILD_RUN_NOTICES.RUN_DELETED
            : INLINE_CHILD_RUN_NOTICES.ATTEMPT_MISSING;
      }
      level.selected =
        selection?.attempt !== undefined &&
        level.attempts.includes(selection.attempt)
          ? selection.attempt
          : fallback;
      if (level.selected === undefined) {
        if (record && fallback === undefined)
          result.notice = INLINE_CHILD_RUN_NOTICES.RUN_DELETED;
        break;
      }
      entries.push({ segment: childSegment, attempt: level.selected });
    }
    if (entries.length === address.inlinePath.length && entries.length) {
      const selected = WorkflowPaths.childAddressOf(root, entries);
      await readRun(stateRoot, selected);
      result.runAddress = selected;
    }
  } catch {
    result.notice = INLINE_CHILD_RUN_NOTICES.RUN_DELETED;
  }
  return result;
}

export async function inlineAddressOf(
  stateRoot: string,
  child: ChildRunAddress
): Promise<InlineViewAddress | undefined> {
  const root = { workflowKey: child.workflowKey, runRef: child.runRef };
  const inlinePath: string[] = [];
  const levels: { pass?: number; attempt: number }[] = [];
  try {
    for (const [index, entry] of child.child.entries()) {
      const parent = index
        ? WorkflowPaths.childAddressOf(root, child.child.slice(0, index))
        : root;
      const file = await readRun(stateRoot, parent);
      const converted = inlineSegmentOfChildSegment(
        entry.segment,
        file.steps ?? []
      );
      if (!converted) return undefined;
      inlinePath.push(converted.segment);
      levels.push({
        ...(converted.pass === undefined ? {} : { pass: converted.pass }),
        attempt: entry.attempt,
      });
    }
    return {
      workflowKey: child.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: { ...root, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN },
      inlinePath,
      levels,
    };
  } catch {
    return undefined;
  }
}
