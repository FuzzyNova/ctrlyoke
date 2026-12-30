/**
 * The attempts of each step's latest run, and the final-step passes, derived
 * from the output history. Pure: the hooks in `hooks/useLatestStepOutput.ts`
 * pick the displayed history.
 */
import {
  cliEntryIdentityKey,
  getCliEntryIdentity,
} from "@root/utils/OutputAttemptIdentity";
import type {
  OrderedCliHistoryEntry,
  OrderedHistoryEntry,
  OutputAttemptRef,
} from "@root/types/OutputHistoryTypes";
import {
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  STEP_ATTEMPT_RETRIED_STATUS,
  STEP_STATUS,
  isPromptExecutionPhase,
  type StepStatus,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { CliOutput } from "../types/messages";
import {
  getTargetKey,
  toOutputMessageTarget,
  type OutputMessageTarget,
} from "./outputProjection";
import { workflowViewAddressKey } from "./viewAddress";

export interface StepAttempt extends OutputAttemptRef {
  /** Newest snapshot; duration and tokens derive from it. */
  cliOutput: CliOutput;
}

export interface TargetAttempts {
  target: OutputMessageTarget;
  latestRunIndex: number;
  /**
   * Attempts of the latest run only, in chronological order. Empty while a
   * re-run has only run its worktree setup or condition scripts.
   */
  attempts: readonly StepAttempt[];
}

/** Keyed by `getTargetKey(target)`. */
export type StepAttemptIndex = ReadonlyMap<string, TargetAttempts>;

export interface FinalPassDividerPosition {
  loopIndex: number;
  /** Queue step after which the divider is drawn; -1 is the top of the list. */
  stepIndex: number;
}

/**
 * Place each listed pass after the last queue step whose execution entry
 * precedes that pass. Status notices do not prove that a step ran.
 */
function buildFinalPassDividerPositions(
  entries: readonly OrderedHistoryEntry[],
  loopIndexes: readonly number[],
  stepCount: number,
  parallelGroups: readonly { startIndex: number; endIndex: number }[] = []
): readonly FinalPassDividerPosition[] {
  if (stepCount <= 0) return [];
  const positions: FinalPassDividerPosition[] = [];
  for (const loopIndex of loopIndexes) {
    const passPosition = entries.findIndex(
      (entry) =>
        (entry.kind === OUTPUT_HISTORY_KINDS.CLI ||
          entry.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW) &&
        entry.target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
        entry.target.loopIndex === loopIndex &&
        (entry.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW ||
          isPromptExecutionPhase(entry.phase))
    );
    if (passPosition < 0) continue;
    let queueIndex = -1;
    for (let i = 0; i < passPosition; i++) {
      const entry = entries[i];
      if (
        (entry.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW ||
          entry.kind === OUTPUT_HISTORY_KINDS.CLI) &&
        entry.target.kind === FINAL_STEP_PHASES.QUEUE
      ) {
        queueIndex = Math.max(queueIndex, entry.target.stepIndex);
      }
    }
    let position = Math.min(queueIndex, stepCount - 1);
    const group = parallelGroups.find(
      ({ startIndex, endIndex }) =>
        position >= startIndex && position <= endIndex
    );
    if (group) position = Math.min(group.endIndex, stepCount - 1);
    if (position < stepCount - 1)
      positions.push({ loopIndex, stepIndex: position });
  }
  return positions;
}

const dividerPositionCache = new WeakMap<
  readonly OrderedHistoryEntry[],
  Map<string, readonly FinalPassDividerPosition[]>
>();
let lastDividerPositions: readonly FinalPassDividerPosition[] = [];

/** Cached once for each ordered-history write; unchanged positions keep identity. */
export function getFinalPassDividerPositions(
  entries: readonly OrderedHistoryEntry[],
  loopIndexes: readonly number[],
  stepCount: number,
  parallelGroups: readonly { startIndex: number; endIndex: number }[] = []
): readonly FinalPassDividerPosition[] {
  const configKey = `${stepCount}|${loopIndexes.join(",")}|${parallelGroups
    .map(({ startIndex, endIndex }) => `${startIndex}-${endIndex}`)
    .join(",")}`;
  let byConfig = dividerPositionCache.get(entries);
  if (!byConfig) {
    byConfig = new Map();
    dividerPositionCache.set(entries, byConfig);
  }
  const cached = byConfig.get(configKey);
  if (cached) return cached;
  const built = buildFinalPassDividerPositions(
    entries,
    loopIndexes,
    stepCount,
    parallelGroups
  );
  const stable =
    built.length === lastDividerPositions.length &&
    built.every(
      (position, i) =>
        position.loopIndex === lastDividerPositions[i].loopIndex &&
        position.stepIndex === lastDividerPositions[i].stepIndex
    )
      ? lastDividerPositions
      : built;
  byConfig.set(configKey, stable);
  lastDividerPositions = stable;
  return stable;
}

export interface StepOutputIndex {
  targets: StepAttemptIndex;
  /** `loopIndex` of every final-step pass that has output in the history. */
  finalPassLoopIndexes: ReadonlySet<number>;
}

function hasSameAttempts(a: TargetAttempts, b: TargetAttempts): boolean {
  return (
    a.latestRunIndex === b.latestRunIndex &&
    a.attempts.length === b.attempts.length &&
    a.attempts.every(
      (attempt, i) =>
        attempt.attemptIndex === b.attempts[i].attemptIndex &&
        attempt.cliOutput === b.attempts[i].cliOutput
    )
  );
}

/**
 * @param previous An earlier result. A target whose attempts are unchanged
 * keeps its object, so its subscribers do not re-render. Equality covers
 * everything a `TargetAttempts` holds, so this stays correct when `previous`
 * came from another run.
 */
export function buildStepOutputIndex(
  entries: readonly OrderedHistoryEntry[],
  previous?: StepAttemptIndex
): StepOutputIndex {
  // A stored timeline holds two entries per attempt (streaming shell, then the
  // result). A Map keeps the first one's position and takes the newest payload.
  const byIdentity = new Map<string, OrderedCliHistoryEntry>();
  const finalPassLoopIndexes = new Set<number>();
  /** The newest re-run each target has script output for. */
  const scriptReruns = new Map<
    string,
    { target: OutputMessageTarget; runIndex: number }
  >();
  for (const entry of entries) {
    const isAttempt =
      entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
      isPromptExecutionPhase(entry.phase);
    if (isAttempt) {
      byIdentity.set(
        cliEntryIdentityKey(getCliEntryIdentity(entry)),
        entry as OrderedCliHistoryEntry
      );
    } else if (entry.kind === OUTPUT_HISTORY_KINDS.CLI) {
      const { runIndex } = getCliEntryIdentity(entry);
      const target = toOutputMessageTarget(entry.target);
      const key = getTargetKey(target);
      if (runIndex > (scriptReruns.get(key)?.runIndex ?? 0)) {
        scriptReruns.set(key, { target, runIndex });
      }
    }
    if (
      (isAttempt || entry.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW) &&
      entry.target.kind === FINAL_STEP_PHASES.FINAL_STEP
    ) {
      finalPassLoopIndexes.add(entry.target.loopIndex);
    }
  }

  const collected = new Map<
    string,
    TargetAttempts & { attempts: StepAttempt[] }
  >();
  for (const entry of byIdentity.values()) {
    const { runIndex, attemptIndex } = getCliEntryIdentity(entry);
    const target = toOutputMessageTarget(entry.target);
    const key = getTargetKey(target);
    let item = collected.get(key);
    if (!item || runIndex > item.latestRunIndex) {
      item = { target, latestRunIndex: runIndex, attempts: [] };
      collected.set(key, item);
    }
    if (runIndex === item.latestRunIndex) {
      item.attempts.push({
        runIndex,
        attemptIndex,
        cliOutput: entry.cliOutput,
      });
    }
  }

  // A script of a later run means that the attempts collected are superseded.
  for (const [key, { target, runIndex }] of scriptReruns) {
    if (runIndex > (collected.get(key)?.latestRunIndex ?? 0)) {
      collected.set(key, { target, latestRunIndex: runIndex, attempts: [] });
    }
  }

  const targets = new Map<string, TargetAttempts>();
  for (const [key, item] of collected) {
    const before = previous?.get(key);
    targets.set(key, before && hasSameAttempts(before, item) ? before : item);
  }
  return { targets, finalPassLoopIndexes };
}

const cache = new WeakMap<readonly OrderedHistoryEntry[], StepOutputIndex>();
let lastBuilt: StepOutputIndex | undefined;

/**
 * `buildStepOutputIndex`, cached by the entries array, so every selector
 * shares one pass per store write.
 */
export function getStepOutputIndex(
  entries: readonly OrderedHistoryEntry[]
): StepOutputIndex {
  let index = cache.get(entries);
  if (!index) {
    index = buildStepOutputIndex(entries, lastBuilt?.targets);
    cache.set(entries, index);
    lastBuilt = index;
  }
  return index;
}

/**
 * `loopIndex` of every final-step pass with output, ascending: those in the
 * history, plus running children, which have no settlement entry yet.
 */
export function getFinalPassLoopIndexesWithOutput(
  entries: readonly OrderedHistoryEntry[],
  childRunRows: readonly ChildRunRowData[]
): number[] {
  const passes = new Set(getStepOutputIndex(entries).finalPassLoopIndexes);
  for (const row of childRunRows) {
    // A row's `pass` is 1-based.
    if (row.pass !== undefined) passes.add(row.pass - 1);
  }
  return [...passes].sort((a, b) => a - b);
}

/**
 * The passes to list. `loopCount` (0-based, the current pass) bounds them,
 * because a rewind resets it while older passes stay in the history.
 */
export function getFinalStepPassLoopIndexes(
  entries: readonly OrderedHistoryEntry[],
  childRunRows: readonly ChildRunRowData[],
  loopCount: number
): number[] {
  return getFinalPassLoopIndexesWithOutput(entries, childRunRows).filter(
    (loopIndex) => loopIndex <= loopCount
  );
}

/**
 * The key an open attempt list is remembered by. The view address keeps a
 * child run's step 1 apart from its parent's, and the run index makes a re-run
 * start closed.
 */
export function getAttemptListKey(
  address: WorkflowViewAddress | null,
  targetKey: string,
  latestRunIndex: number
): string {
  return `${getAttemptListViewKey(address)}|${targetKey}:run${latestRunIndex}`;
}

/** The same for the final step's list of passes. */
export function getFinalPassListKey(
  address: WorkflowViewAddress | null
): string {
  return `${getAttemptListViewKey(address)}|final-passes`;
}

function getAttemptListViewKey(address: WorkflowViewAddress | null): string {
  return address ? workflowViewAddressKey(address) : "";
}

export type StepAttemptDisplayStatus =
  StepStatus | typeof STEP_ATTEMPT_RETRIED_STATUS;

function recordedFailure({ errorMessage, exitCode }: CliOutput): boolean {
  return Boolean(errorMessage) || (exitCode !== undefined && exitCode !== 0);
}

/**
 * The status to show for one attempt. The webview gets no per-attempt outcome,
 * so it is derived from the attempt's place in the target and its output.
 */
export function getStepAttemptStatus(
  { target, attempts }: TargetAttempts,
  attempt: StepAttempt,
  options: {
    /** The step's own status; the final step's for a pass. */
    stepStatus: StepStatus;
    /** For a final-step target: the newest pass. */
    latestPassLoopIndex?: number;
    /** A retry was announced and has no output, so no entry is the latest. */
    hasUnindexedRetry?: boolean;
  }
): StepAttemptDisplayStatus {
  const isLastOfTarget =
    !options.hasUnindexedRetry &&
    attempts[attempts.length - 1]?.attemptIndex === attempt.attemptIndex;
  const isEarlierPass =
    target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
    options.latestPassLoopIndex !== undefined &&
    target.index < options.latestPassLoopIndex;
  if (isLastOfTarget && !isEarlierPass) return options.stepStatus;
  if (recordedFailure(attempt.cliOutput)) return STEP_STATUS.FAILED;
  return isLastOfTarget ? STEP_STATUS.COMPLETED : STEP_ATTEMPT_RETRIED_STATUS;
}
