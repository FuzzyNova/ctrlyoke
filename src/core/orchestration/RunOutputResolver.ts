import { getWorkflowStepDisplayText } from "../../utils/InlineWorkflowSummary";
import * as path from "path";
import * as fs from "fs";
import type {
  ScriptRuntimeOutput,
  SubWorkflowOutput,
  ScriptVerdict,
  SubWorkflowStep,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  getStepType,
  isPromptStep,
  isScriptStep,
  isSubWorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  CLI_EVENT_TYPES,
  DIFF_CHANGE_TYPES,
  FINAL_STEP_PHASES,
  EXECUTION_STATES,
  STEP_TYPES,
  PRIOR_CONTEXT_DETAILS,
  INITIAL_TIMELINE_REVISION,
  PRIOR_CONTEXT_ITEM_TYPES,
  PRIOR_CONTEXT_KEYWORDS,
  RUN_OUTPUT_RESOLVER_EVENT_KINDS,
  RUN_FILE_CHANGE_SCOPES,
  SCRIPT_OUTPUT_SOURCES,
  EXECUTION_PHASES,
  PRIOR_CONTEXT_LIMITS,
  PRIOR_CONTEXT_TRUNCATION,
  StepOutputTextMode,
  type ExecutionPhase,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import {
  toSubWorkflowSettlement,
  type SubWorkflowSettlement,
} from "./SubWorkflowSettlements";
import {
  outputAttemptKey,
  outputTargetKey,
} from "../../utils/OutputTargetKeys";
import type {
  CliEvent,
  FileDeleteData,
  FileEditData,
  FileWriteData,
} from "../../types/CliOutputTypes";
import type { CliOutput } from "../../types/WebviewMessageTypes";
import type { StepOutputSource } from "../../utils/StepOutputText";
import { getStepOutputText } from "../../utils/StepOutputText";
import {
  TIMELINE_ATTEMPT_KINDS,
  TIMELINE_ATTEMPT_START_REASONS,
  getTimelineAttemptKindForScriptOutputSource,
  TIMELINE_ATTEMPT_TERMINAL_STATES,
  TIMELINE_EVENT_TYPES,
  type TimelineAttemptKind,
  type TimelineAttemptStartReason,
  type TimelineAttemptTerminalState,
  type WorkflowRuntimeTransitionPayload,
  type WorkflowDefinitionSnapshot,
  type WorkflowRunManifest,
  TIMELINE_STORAGE_FILES,
  type WorkflowTimelineEvent,
  type AttemptStartedEvent,
  type AttemptTerminatedEvent,
  type ScriptExecutionRecordedEvent,
  type SubWorkflowSettledEvent,
} from "../../types/WorkflowTimelineTypes";
import { normalizeCliEvents } from "../../utils/CliEventNormalizer";
import {
  countStructuredPatchChanges,
  countUnifiedDiffChanges,
  formatCreatedFileDiff,
  formatEditDiff,
} from "../../utils/CliEventDiff";
import { StreamingCliOutputAccumulator } from "../../utils/StreamingCliOutputAccumulator";
import { evaluateFileAccess } from "../../utils/FileAccessPolicy";
import {
  hasRecordedContextWindow,
  withFollowUpContextWindow,
  type OutputContextWindow,
} from "../../utils/OutputContextWindow";
import { Log } from "../../utils/Log";
import { formatChildRunSelector } from "../../utils/ChildRunSelector";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import { TimelineRecorder } from "./TimelineRecorder";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  type PriorContextDetail,
  type PriorContextFileChange,
  type PriorContextItem,
} from "../HarnessIntegration";
import {
  boundPriorContextText,
  projectPriorContextTranscript,
  type PriorContextText,
} from "../PriorContextTranscript";
import type {
  StepAttemptEndCondition,
  StepAttemptSummary,
} from "../StepAttemptSummary";
import {
  deduplicatePriorContextItems,
  mergePriorContextReferences,
  type PriorContextRequest,
} from "../../utils/PriorContextMerge";

/** Immutable definition and step selected for one persisted attempt. */
export interface ResolvedAttemptDefinition {
  definitionRevision: number;
  definition: WorkflowDefinitionSnapshot;
  step?: WorkflowStep;
}

/** Stable per-attempt identity shared by every resolver event. */
export interface ResolvedRunAttempt {
  target: OutputExecutionTarget;
  runIndex: number;
  attemptIndex: number;
  phase?: ExecutionPhase;
  definition?: ResolvedAttemptDefinition;
}

interface ResolvedRunAttemptOutput extends ResolvedRunAttempt {
  output: CliOutput;
  kind: TimelineAttemptKind;
}

export interface ResolvedRunAttemptValue
  extends ResolvedRunAttempt, StepOutputSource {
  subWorkflowOutput?: SubWorkflowOutput;
  prompt?: string;
  kind?: TimelineAttemptKind;
  startReason?: TimelineAttemptStartReason;
  terminalState?: TimelineAttemptTerminalState;
  terminalReason?: string;
}

function createWorkflowPriorContextItem(
  index: number,
  step: SubWorkflowStep,
  output: SubWorkflowOutput,
  detail: PriorContextDetail,
  extra: Partial<PriorContextItem> = {}
): PriorContextItem {
  return {
    index,
    ...(step.name ? { name: step.name } : {}),
    detail,
    ...extra,
    subWorkflow: { output },
    stepKind: getStepType(step),
    ...(typeof step.workflow === "string"
      ? { workflowPath: step.workflow }
      : {}),
  };
}

/** Identity and timing shared by both attempt lifecycle records. */
interface RunAttemptLifecycleRecord extends ResolvedRunAttemptIdentity {
  timestampMs: number;
}

/**
 * A payload-free attempt lifecycle record. Pre/end-condition and worktree
 * setup scripts record their own attempts under the step attempt's
 * `runIndex`/`attemptIndex`, told apart by `phase`; see `isStepAttemptKind()`.
 */
export type RunAttemptLifecycleEvent =
  | (RunAttemptLifecycleRecord & {
      eventType: typeof TIMELINE_EVENT_TYPES.ATTEMPT_STARTED;
      attemptKind: TimelineAttemptKind;
    })
  | (RunAttemptLifecycleRecord & {
      eventType: typeof TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED;
      terminalState: TimelineAttemptTerminalState;
    })
  | (RunAttemptLifecycleRecord & {
      /** Only yielded for phase scripts; see `phaseScriptRecordTerminates`. */
      eventType: typeof TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED;
      phase: ExecutionPhase;
    })
  | (RunAttemptLifecycleRecord & {
      eventType: typeof TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED;
      terminalState: TimelineAttemptTerminalState;
    });

/**
 * Phase scripts (pre/end conditions, worktree setup) never get an
 * `attemptTerminated` record. Their `scriptExecutionRecorded` is written only
 * after the process has finished, so it is their terminal record. Every
 * projection of attempt state must close a phase attempt on it.
 */
export function phaseScriptRecordTerminates(
  phase: ExecutionPhase | undefined
): phase is ExecutionPhase {
  return phase !== undefined;
}

/** The identity fields of an attempt, without its definition snapshot. */
export type ResolvedRunAttemptIdentity = Pick<
  ResolvedRunAttempt,
  "target" | "runIndex" | "attemptIndex" | "phase"
>;

/**
 * Whether an attempt kind is one of a step's own executions (an AI prompt or
 * a script step). Condition scripts and worktree setup run alongside a step
 * attempt and share its indices, so they are not separate attempts of it.
 */
export function isStepAttemptKind(kind: TimelineAttemptKind): boolean {
  return (
    kind !== TIMELINE_ATTEMPT_KINDS.CONDITION &&
    kind !== TIMELINE_ATTEMPT_KINDS.SETUP
  );
}

/** Map a settled child workflow outcome to the attempt lifecycle state. */
export function subWorkflowOutcomeTerminalState(
  status: SubWorkflowOutput["outcome"]["status"]
): TimelineAttemptTerminalState {
  switch (status) {
    case EXECUTION_STATES.COMPLETED:
      return TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED;
    case "cancelled":
      return TIMELINE_ATTEMPT_TERMINAL_STATES.CANCELLED;
    default:
      return TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED;
  }
}

export type RunFileChangeOperation =
  | typeof DIFF_CHANGE_TYPES.CREATED
  | typeof DIFF_CHANGE_TYPES.MODIFIED
  | typeof DIFF_CHANGE_TYPES.DELETED;
export type RunFileChangeScope =
  (typeof RUN_FILE_CHANGE_SCOPES)[keyof typeof RUN_FILE_CHANGE_SCOPES];

export interface RunFileChangeProjection {
  /** Workspace-relative for workspace files; absolute only when explicitly external. */
  path: string;
  scope: RunFileChangeScope;
  operations: RunFileChangeOperation[];
}

export interface RunLatestAttemptProjection {
  /** Public 1-based ordinal across initial, retry, and resumed attempts. */
  number: number;
  startReason: TimelineAttemptStartReason;
  terminalState?: TimelineAttemptTerminalState;
  terminalReason?: string;
}

export type { StepAttemptEndCondition, StepAttemptSummary };

export interface StepAttemptHistory {
  /** Every step attempt of the target, oldest first. */
  attempts: StepAttemptSummary[];
  /** The full value of the selected attempt; unset when it was not found. */
  selected?: { summary: StepAttemptSummary; value: ResolvedRunAttemptValue };
}

export interface RunAttemptProjection {
  target: OutputExecutionTarget;
  attempts: number;
  latestAttempt?: RunLatestAttemptProjection;
  filesChanged: RunFileChangeProjection[];
  scriptOutput?: ScriptRuntimeOutput;
}

export interface RunFinalStepProjection {
  passCount: number;
  attempts: number;
  filesChanged: RunFileChangeProjection[];
  latestPass?: RunAttemptProjection;
}

export interface RunOutputProjection {
  /** Queue targets only. Final-step loops are reduced into `finalStep`. */
  targets: Map<string, RunAttemptProjection>;
  finalStep?: RunFinalStepProjection;
  /** Settled direct child runs, in the order their timeline events were written. */
  subWorkflowRuns?: SubWorkflowSettlement[];
}

export interface RunOutputProjectionOptions {
  workspaceRoot: string;
  /** Additional trusted workspace folders for multi-root workspaces. */
  workspaceRoots?: readonly string[];
  approvedExternalRoots?: readonly string[];
}

/**
 * A read bounded to what a run looked like at some earlier moment: the parent
 * view a child was launched with (I9). Events after `maxSequence`, and
 * definitions past `maxDefinitionRevision`, do not exist for the reader.
 */
export interface RunReadCutoff {
  /** Last timeline sequence number that is visible. */
  readonly maxSequence?: number;
  /** Newest definition revision that is visible. */
  readonly maxDefinitionRevision?: number;
  /**
   * Last visible timestamp. Set for runs reached through the cut run's
   * workflow steps, whose own sequences are unrelated to the cut run's.
   */
  readonly maxTimestampMs?: number;
  /** Final-step passes `[0, n)` that are visible; unset shows every pass. */
  readonly finalStepPassesVisible?: number;
}

/** Timestamp of the last event a cutoff let through, filled in while streaming. */
interface CutoffObservation {
  timestampMs?: number;
}

interface OpenAttemptState {
  value: ResolvedRunAttemptValue;
  deltas: StreamingCliOutputAccumulator;
  terminated: boolean;
  /** Reopened after this attempt was already settled and yielded. */
  continuation: boolean;
  /**
   * Latest context window a follow-up reported. Applied when the attempt
   * settles, because the attempt's own aggregate can be recorded after it.
   */
  followUpContextWindow?: OutputContextWindow;
}

/**
 * A lossless, append-order projection of response-bearing timeline events.
 * Consumers can process this incrementally instead of materializing an entire
 * run log. `output` is the same CliOutput shape used by history/dashboard
 * preview consumers, while script and terminal facts remain explicit.
 */
export type RunOutputResolverEvent =
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.SUB_WORKFLOW_SETTLED;
      attempt: ResolvedRunAttempt;
      settlement: SubWorkflowSettlement;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_STARTED;
      attempt: ResolvedRunAttempt;
      attemptKind: TimelineAttemptKind;
      startReason: TimelineAttemptStartReason;
      prompt: string;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_CHUNK;
      attempt: ResolvedRunAttempt;
      chunk: string;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_EVENTS;
      attempt: ResolvedRunAttempt;
      events: CliEvent[];
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.OUTPUT;
      attempt: ResolvedRunAttemptOutput;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.SCRIPT_EXECUTION;
      attempt: ResolvedRunAttempt;
      scriptOutput: ScriptRuntimeOutput;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.RETRY_SCHEDULED;
      attempt: ResolvedRunAttempt;
      previousAttemptIndex: number;
      retryPrompt: string;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.FOLLOW_UP_RESPONSE_APPENDED;
      attempt: ResolvedRunAttempt;
      responseTextLength: number;
      eventCount: number;
      /** Context window the follow-up turn reported, when it reported one. */
      contextWindow?: OutputContextWindow;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_TERMINATED;
      attempt: ResolvedRunAttempt;
      terminalState: TimelineAttemptTerminalState;
      reason?: string;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUNTIME_TRANSITION;
      transition: WorkflowRuntimeTransitionPayload;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUN_TERMINATED;
      executionState: ExecutionState;
      stepCount: number;
    };

/**
 * Settled-attempt projection plus the run-level facts that do not belong to
 * an individual attempt. Attempts are emitted in timeline settle order; in a
 * parallel group that can differ from start order, matching live CLI output.
 */
export type RunOutputResolverAttemptEvent =
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED;
      attempt: ResolvedRunAttemptValue;
      /** True when the timeline ended before ATTEMPT_TERMINATED was recorded. */
      unterminated: boolean;
      /**
       * True when this attempt was already settled earlier in the stream and
       * this value carries records appended afterwards (a post-completion
       * follow-up recorded after RUN_TERMINATED or another attempt's events).
       * A re-recorded aggregate is cumulative and supersedes the earlier
       * value; the prompt and terminal state live only on that earlier value.
       */
      continuation: boolean;
      /**
       * True when a continuation recorded only streamed events and no fresh
       * aggregate. Its `output` then holds just the follow-up's own events,
       * which extend the earlier value's output rather than replace it.
       */
      appendsOutput: boolean;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUNTIME_TRANSITION;
      transition: WorkflowRuntimeTransitionPayload;
    }
  | {
      kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUN_TERMINATED;
      executionState: ExecutionState;
      stepCount: number;
    };

/**
 * Streaming, bounded-memory response reader for one run timeline.
 *
 * The resolver deliberately does not use `TimelineRecorder.readEvents()`: it
 * walks JSONL in append order and retains only the current definition revision.
 * `resolveAttempt()` is a convenience reduction that retains only one attempt's
 * output (the value it returns), never the run's complete event log.
 */
/** Visited-set key for sub-workflow recursion: one entry per run address. */
function subWorkflowVisitKey(workflowKey: string, runRef: string): string {
  return `${workflowKey}/${runRef}`;
}

/**
 * The address of the run a manifest belongs to, nested or top-level; undefined
 * for a manifest outside the run storage (a test or tooling path).
 */
function runAddressOfManifest(
  workspaceRoot: string,
  manifestPath: string
): RunAddress | undefined {
  const parsed = WorkflowPaths.parseRunTreeArtifactPath(
    workspaceRoot,
    manifestPath
  );
  if (!parsed || parsed.fileName !== TIMELINE_STORAGE_FILES.MANIFEST)
    return undefined;
  return parsed.childPath?.length
    ? WorkflowPaths.childAddressOf(parsed, parsed.childPath)
    : { workflowKey: parsed.workflowKey, runRef: parsed.runRef };
}

/** Visited-set key of a run address: the root run, then its child selector. */
function runAddressVisitKey(address: RunAddress): string {
  const root = subWorkflowVisitKey(address.workflowKey, address.runRef);
  return address.child
    ? `${root}/${formatChildRunSelector(address.child)}`
    : root;
}

/** The same key, from a run's manifest path (`<runsRoot>/<workflowKey>/<runRef>/manifest.json`). */
function subWorkflowVisitKeyFromManifest(
  manifestPath: string,
  workspaceRoot: string
): string {
  const address = runAddressOfManifest(workspaceRoot, manifestPath);
  if (address) return runAddressVisitKey(address);
  const runDirectory = path.dirname(manifestPath);
  return subWorkflowVisitKey(
    path.basename(path.dirname(runDirectory)),
    path.basename(runDirectory)
  );
}

/**
 * The run a settled workflow step launched. A relocated child is the
 * settlement's `child` entry under the run that recorded it. Undefined when
 * the step failed before a child run existed.
 */
function childRunOfSettlement(
  parent: RunAddress | undefined,
  output: SubWorkflowOutput
): RunAddress | undefined {
  if (!output.child || !parent) return undefined;
  return WorkflowPaths.childAddressOf(parent, [
    ...(parent.child ?? []),
    output.child,
  ]);
}

/**
 * The definition a timeline is currently on, carried between calls of
 * `streamFromEvents` that read one timeline in several batches.
 */
export interface ResolverDefinitionState {
  active?: ResolvedAttemptDefinition;
}

export class RunOutputResolver {
  constructor(
    private readonly recorder: TimelineRecorder = new TimelineRecorder()
  ) {}

  /** Build the same workflow item used by prior-context resolution, with its descendants. */
  async resolveWorkflowPriorContextItem(
    manifestPath: string,
    index: number,
    step: SubWorkflowStep,
    output: SubWorkflowOutput,
    options: RunOutputProjectionOptions,
    detail: PriorContextDetail = PRIOR_CONTEXT_DETAILS.FULL
  ): Promise<PriorContextItem> {
    const item = createWorkflowPriorContextItem(index, step, output, detail);
    const items = await this.resolveSubWorkflowChildren(
      [item],
      options,
      new Set([
        subWorkflowVisitKeyFromManifest(manifestPath, options.workspaceRoot),
      ]),
      undefined,
      manifestPath
    );
    return items[0];
  }

  async *stream(
    manifestPath: string,
    cutoff?: RunReadCutoff,
    observed?: CutoffObservation
  ): AsyncGenerator<RunOutputResolverEvent, void, undefined> {
    const manifest = await this.recorder.readManifest(manifestPath);
    yield* this.streamFromEvents(
      manifest,
      cutoff
        ? applyReadCutoff(
            this.recorder.streamEvents(manifestPath),
            cutoff,
            observed
          )
        : this.recorder.streamEvents(manifestPath)
    );
  }

  /**
   * Read only attempt lifecycle records for compact history projections.
   * JSONL is still scanned sequentially, but output payloads are discarded
   * before any attempt reconstruction or response aggregation.
   */
  async *streamAttemptLifecycle(
    manifestPath: string
  ): AsyncGenerator<RunAttemptLifecycleEvent, void, undefined> {
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (event.eventType === TIMELINE_EVENT_TYPES.ATTEMPT_STARTED) {
        yield {
          eventType: event.eventType,
          target: event.target,
          runIndex: event.runIndex,
          attemptIndex: event.attemptIndex,
          ...(event.phase !== undefined ? { phase: event.phase } : {}),
          timestampMs: event.timestampMs,
          attemptKind: event.payload.kind,
        };
      } else if (event.eventType === TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED) {
        yield {
          eventType: event.eventType,
          ...lifecycleRecord(event),
          terminalState: event.payload.terminalState,
        };
      } else if (
        event.eventType === TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED &&
        phaseScriptRecordTerminates(event.phase)
      ) {
        yield {
          eventType: event.eventType,
          ...lifecycleRecord(event),
          phase: event.phase,
        };
      } else if (
        event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
      ) {
        yield {
          eventType: event.eventType,
          ...lifecycleRecord(event),
          terminalState: subWorkflowOutcomeTerminalState(
            event.payload.outcome.status
          ),
        };
      }
    }
  }

  /**
   * Same projection as `stream()`, but over an already-loaded manifest and
   * event list instead of re-reading `manifestPath` from disk. Used by
   * callers (e.g. `OutputHistoryTimelineAdapter`) that already hold both from
   * a prior `TimelineRecorder` read, so a run's events are parsed once.
   */
  async *streamFromEvents(
    manifest: WorkflowRunManifest,
    events:
      Iterable<WorkflowTimelineEvent> | AsyncIterable<WorkflowTimelineEvent>,
    definitionState: ResolverDefinitionState = {}
  ): AsyncGenerator<RunOutputResolverEvent, void, undefined> {
    // The manifest's initial definition is the timeline's first revision. A
    // joined child's own counter starts there regardless of its root's
    // revision (design §5.5), so this holds for every run. A caller feeding a
    // timeline in several batches passes the same `definitionState` each time,
    // so a revision committed in an earlier batch stays active in the next.
    let activeDefinition: ResolvedAttemptDefinition | undefined =
      definitionState.active ??
      (manifest.initialDefinition
        ? {
            definitionRevision: INITIAL_TIMELINE_REVISION,
            definition: manifest.initialDefinition,
          }
        : undefined);
    definitionState.active = activeDefinition;

    for await (const event of events) {
      if (
        event.eventType === TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED
      ) {
        activeDefinition = {
          definitionRevision: event.payload.definitionRevision,
          definition: event.payload.definition,
        };
        definitionState.active = activeDefinition;
        continue;
      }

      switch (event.eventType) {
        case TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUNTIME_TRANSITION,
            transition: event.payload.transition,
          };
          break;
        case TIMELINE_EVENT_TYPES.ATTEMPT_STARTED: {
          const attempt = this.createAttemptReference(
            event.target,
            event.runIndex,
            event.attemptIndex,
            event.definitionRevision,
            activeDefinition,
            event.phase
          );
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_STARTED,
            attempt,
            attemptKind: event.payload.kind,
            startReason: event.payload.startReason,
            prompt: event.payload.prompt,
          };
          break;
        }
        case TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED: {
          const attempt = this.createAttemptReference(
            event.target,
            event.runIndex ?? 0,
            event.attemptIndex,
            event.definitionRevision ?? activeDefinition?.definitionRevision,
            activeDefinition,
            event.phase
          );
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.OUTPUT,
            attempt: {
              ...attempt,
              output: event.payload.cliOutput,
              kind: event.payload.cliOutput.source
                ? getTimelineAttemptKindForScriptOutputSource(
                    event.payload.cliOutput.source
                  )
                : (event.responseKind ?? TIMELINE_ATTEMPT_KINDS.AI),
            },
          };
          break;
        }
        case TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_CHUNK,
            attempt: this.createAttemptReference(
              event.target,
              event.runIndex ?? 0,
              event.attemptIndex,
              activeDefinition?.definitionRevision,
              activeDefinition,
              event.phase
            ),
            chunk: event.payload.chunk,
          };
          break;
        case TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_EVENTS,
            attempt: this.createAttemptReference(
              event.target,
              event.runIndex ?? 0,
              event.attemptIndex,
              event.definitionRevision ?? activeDefinition?.definitionRevision,
              activeDefinition,
              event.phase
            ),
            events: event.payload.events,
          };
          break;
        case TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.SCRIPT_EXECUTION,
            attempt: this.createAttemptReference(
              event.target,
              event.runIndex,
              event.attemptIndex,
              event.definitionRevision,
              activeDefinition,
              event.phase
            ),
            scriptOutput: event.payload,
          };
          break;
        case TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.SUB_WORKFLOW_SETTLED,
            attempt: this.createAttemptReference(
              event.target,
              event.runIndex,
              event.attemptIndex,
              event.definitionRevision,
              activeDefinition,
              event.phase
            ),
            settlement: toSubWorkflowSettlement(event),
          };
          break;
        case TIMELINE_EVENT_TYPES.RETRY_SCHEDULED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.RETRY_SCHEDULED,
            attempt: this.createAttemptReference(
              event.target,
              event.runIndex,
              event.attemptIndex,
              event.definitionRevision,
              activeDefinition,
              event.phase
            ),
            previousAttemptIndex: event.payload.previousAttemptIndex,
            retryPrompt: event.payload.retryPrompt,
          };
          break;
        case TIMELINE_EVENT_TYPES.FOLLOW_UP_RESPONSE_APPENDED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.FOLLOW_UP_RESPONSE_APPENDED,
            attempt: this.createAttemptReference(
              event.target,
              event.runIndex,
              event.attemptIndex,
              event.definitionRevision,
              activeDefinition,
              event.phase
            ),
            responseTextLength: event.payload.responseTextLength,
            eventCount: event.payload.eventCount,
            ...(event.payload.contextWindow
              ? { contextWindow: event.payload.contextWindow }
              : {}),
          };
          break;
        case TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_TERMINATED,
            attempt: this.createAttemptReference(
              event.target,
              event.runIndex,
              event.attemptIndex,
              event.definitionRevision,
              activeDefinition
            ),
            terminalState: event.payload.terminalState,
            ...(event.payload.reason ? { reason: event.payload.reason } : {}),
          };
          break;
        case TIMELINE_EVENT_TYPES.RUN_TERMINATED:
          yield {
            kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUN_TERMINATED,
            executionState: event.payload.executionState,
            stepCount: event.payload.stepCount,
          };
          break;
      }
    }
  }

  /**
   * Fold each attempt's streamed deltas and aggregate into one settled value.
   * Open-attempt state is discarded as soon as it settles, apart from a
   * just-terminated value held briefly so contiguous follow-up records remain
   * part of the same logical attempt. Retained memory stays bounded by the
   * number of concurrently open attempts (plus the key strings of settled
   * attempts). Attempts from a parallel group are yielded in settle order
   * rather than sorted by target.
   *
   * Post-completion follow-ups are recorded after RUN_TERMINATED, so an
   * attempt can receive records after it was already settled. Those records
   * reopen it and it settles again with `continuation: true`; reducers must
   * fold that value over the earlier one via `foldSettledAttempt()`.
   */
  async *streamAttempts(
    manifestPath: string,
    cutoff?: RunReadCutoff,
    observed?: CutoffObservation
  ): AsyncGenerator<RunOutputResolverAttemptEvent, void, undefined> {
    const openAttempts = new Map<string, OpenAttemptState>();
    const settledKeys = new Set<string>();

    for await (const event of this.stream(manifestPath, cutoff, observed)) {
      if (
        event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUNTIME_TRANSITION ||
        event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUN_TERMINATED
      ) {
        yield* this.drainSettledAttempts(openAttempts, settledKeys);
        yield event;
        continue;
      }

      const key = getAttemptKey(event.attempt);
      yield* this.drainSettledAttempts(openAttempts, settledKeys, key);
      const state =
        openAttempts.get(key) ??
        this.createOpenAttemptState(event.attempt, settledKeys.has(key));
      openAttempts.set(key, state);
      state.value.definition =
        event.attempt.definition ?? state.value.definition;

      switch (event.kind) {
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_STARTED:
          state.value.prompt = event.prompt;
          state.value.kind = event.attemptKind;
          state.value.startReason = event.startReason;
          break;
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.OUTPUT:
          // A fresh aggregate supersedes every delta buffered before it.
          state.deltas.discard(key);
          state.value.output = event.attempt.output;
          state.value.kind = event.attempt.kind;
          // An aggregate carrying its own reading is newer than any follow-up
          // recorded before it.
          if (hasRecordedContextWindow(event.attempt.output)) {
            state.followUpContextWindow = undefined;
          }
          break;
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_CHUNK:
          state.deltas.appendChunk(key, event.chunk);
          break;
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_EVENTS:
          state.deltas.appendEvents(key, event.events);
          break;
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.SCRIPT_EXECUTION:
          state.value.scriptOutput = event.scriptOutput;
          if (phaseScriptRecordTerminates(event.attempt.phase)) {
            state.terminated = true;
          }
          break;
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.SUB_WORKFLOW_SETTLED:
          state.value.subWorkflowOutput = event.settlement.output;
          state.terminated = true;
          break;
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_TERMINATED:
          state.value.terminalState = event.terminalState;
          state.value.terminalReason = event.reason;
          state.terminated = true;
          break;
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.FOLLOW_UP_RESPONSE_APPENDED:
          state.followUpContextWindow =
            event.contextWindow ?? state.followUpContextWindow;
          break;
        case RUN_OUTPUT_RESOLVER_EVENT_KINDS.RETRY_SCHEDULED:
          break;
      }
    }

    for (const [key, state] of openAttempts) {
      yield this.createSettledAttemptEvent(state, key);
    }
  }

  /**
   * Release every attempt that has already terminated, except `exceptKey` —
   * the attempt whose own next record is being folded in, which must stay open
   * so a contiguous follow-up stays part of the same logical attempt.
   */
  private *drainSettledAttempts(
    openAttempts: Map<string, OpenAttemptState>,
    settledKeys: Set<string>,
    exceptKey?: string
  ): Generator<RunOutputResolverAttemptEvent, void, undefined> {
    for (const [key, state] of openAttempts) {
      if (key === exceptKey || !state.terminated) {
        continue;
      }
      openAttempts.delete(key);
      settledKeys.add(key);
      yield this.createSettledAttemptEvent(state, key);
    }
  }

  private createOpenAttemptState(
    attempt: ResolvedRunAttempt,
    continuation: boolean
  ): OpenAttemptState {
    return {
      value: { ...attempt },
      deltas: new StreamingCliOutputAccumulator(),
      terminated: false,
      continuation,
    };
  }

  private createSettledAttemptEvent(
    state: OpenAttemptState,
    key: string
  ): RunOutputResolverAttemptEvent {
    const appendsOutput = state.continuation && !state.value.output;
    if (
      state.value.phase !== undefined &&
      state.value.scriptOutput &&
      !state.value.terminalState
    ) {
      state.value.terminalState = state.value.output?.scriptVerdict
        ? TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED
        : TIMELINE_ATTEMPT_TERMINAL_STATES.CANCELLED;
    }
    return {
      kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED,
      attempt: this.finishAttemptState(state, key, appendsOutput),
      // A continuation's attempt already terminated; follow-ups never record
      // their own ATTEMPT_TERMINATED, so its absence is not an interruption.
      unterminated: !state.terminated && !state.continuation,
      continuation: state.continuation,
      appendsOutput,
    };
  }

  private finishAttemptState(
    state: OpenAttemptState,
    key: string,
    appendsOutput: boolean
  ): ResolvedRunAttemptValue {
    if (state.value.output?.isStreaming) {
      state.value.output = state.deltas.flush(key, state.value.output);
    } else if (appendsOutput) {
      // `recordFollowUpResponse` writes a follow-up burst as streamed events
      // only, so they are the continuation's entire output.
      const empty: CliOutput = { elapsed: 0, isStreaming: false };
      const appended = state.deltas.flush(key, empty);
      if (appended !== empty || state.followUpContextWindow) {
        state.value.output = appended;
      }
    }
    if (state.value.output && state.followUpContextWindow) {
      state.value.output = withFollowUpContextWindow(
        state.value.output,
        state.followUpContextWindow
      );
    }
    return state.value;
  }

  /** Resolve one attempt's current response, preview output, script result, and terminal state. */
  async resolveAttempt(
    manifestPath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number
  ): Promise<ResolvedRunAttemptValue | undefined> {
    let value: ResolvedRunAttemptValue | undefined;
    for await (const event of this.streamAttempts(manifestPath)) {
      if (
        event.kind !== RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED ||
        !isStepAttemptKind(event.attempt.kind ?? TIMELINE_ATTEMPT_KINDS.AI) ||
        !sameAttempt(event.attempt, target, runIndex, attemptIndex)
      ) {
        continue;
      }
      value = foldSettledAttempt(value, event);
    }
    return value;
  }

  /**
   * Resolve the latest attempt for each selected target in one streamed pass.
   * The retained map is bounded by the selected active targets, never by the
   * number of historical timeline events.
   */
  async resolveLatestAttempts(
    manifestPath: string,
    targets: readonly OutputExecutionTarget[]
  ): Promise<Map<string, ResolvedRunAttemptValue>> {
    const requested = new Set(targets.map(outputTargetKey));
    const latest = new Map<string, ResolvedRunAttemptValue>();

    for await (const event of this.streamAttempts(manifestPath)) {
      if (
        event.kind !== RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED ||
        !isStepAttemptKind(event.attempt.kind ?? TIMELINE_ATTEMPT_KINDS.AI) ||
        !requested.has(outputTargetKey(event.attempt.target))
      ) {
        continue;
      }

      const key = outputTargetKey(event.attempt.target);
      const existing = latest.get(key);
      if (
        !existing ||
        isNewerAttempt(event.attempt, existing) ||
        (event.continuation &&
          getAttemptKey(existing) === getAttemptKey(event.attempt))
      ) {
        latest.set(key, foldSettledAttempt(existing, event));
      }
    }

    return latest;
  }

  /**
   * List every step attempt of each selected target, with the full value of
   * one of them: attempt `attemptNumber` when given, otherwise the latest.
   * Every other attempt is reduced to its summary as it settles, so retained
   * memory is one full attempt per target plus a bounded tail per attempt.
   */
  async resolveStepAttemptHistory(
    manifestPath: string,
    targets: readonly OutputExecutionTarget[],
    attemptNumber?: number,
    cutoff?: RunReadCutoff
  ): Promise<Map<string, StepAttemptHistory>> {
    const accumulator = new StepAttemptHistoryAccumulator(targets, {
      attemptNumber,
      retainOutput: true,
    });
    for await (const event of this.streamAttempts(manifestPath, cutoff)) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED) {
        accumulator.record(event);
      }
    }
    return accumulator.histories;
  }

  /**
   * Project selected queue targets and final-step loops in one timeline pass.
   *
   * The final-step targets are reduced as they are encountered: only the
   * aggregate and the highest loop's projection survive. File events are read
   * from both streaming and completed output records because both are durable
   * timeline entries for the same attempt.
   */
  async resolveAttemptProjection(
    manifestPath: string,
    queueTargets: readonly OutputExecutionTarget[],
    finalStepTargets: readonly OutputExecutionTarget[],
    options: RunOutputProjectionOptions
  ): Promise<RunOutputProjection> {
    const queueAccumulators = new Map<string, ProjectionAccumulator>();
    const finalTargetKeys = new Set<string>();
    const projection = this.createEmptyProjection(
      queueTargets,
      finalStepTargets,
      queueAccumulators
    ).projection;
    for (const target of finalStepTargets) {
      finalTargetKeys.add(outputTargetKey(target));
    }

    const finalAccumulator = new ProjectionAccumulator();
    const subWorkflowRuns: RunOutputProjection["subWorkflowRuns"] = [];
    let latestFinalLoop: ProjectionAccumulator | undefined;
    let latestFinalLoopIndex = -1;

    try {
      for await (const event of this.stream(manifestPath)) {
        if (
          event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.SUB_WORKFLOW_SETTLED
        ) {
          // The definition snapshot has `_runtime` stripped, so a step's
          // identity comes from the event itself, never from that snapshot.
          subWorkflowRuns.push(event.settlement);
          const targetAccumulator = queueAccumulators.get(
            outputTargetKey(event.attempt.target)
          );
          if (targetAccumulator) {
            targetAccumulator.recordWorkflowAttempt(
              event.attempt,
              subWorkflowOutcomeTerminalState(
                event.settlement.output.outcome.status
              )
            );
          }
          if (finalTargetKeys.has(outputTargetKey(event.attempt.target))) {
            const terminalState = subWorkflowOutcomeTerminalState(
              event.settlement.output.outcome.status
            );
            finalAccumulator.recordWorkflowAttempt(
              event.attempt,
              terminalState
            );
            const loopIndex = getFinalLoopIndex(event.attempt.target);
            if (loopIndex > latestFinalLoopIndex) {
              latestFinalLoopIndex = loopIndex;
              latestFinalLoop = new ProjectionAccumulator(event.attempt.target);
            }
            if (loopIndex === latestFinalLoopIndex) {
              latestFinalLoop?.recordWorkflowAttempt(
                event.attempt,
                terminalState
              );
            }
          }
        }
        if (
          event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUN_TERMINATED ||
          event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUNTIME_TRANSITION
        ) {
          continue;
        }

        const key = outputTargetKey(event.attempt.target);
        const queueAccumulator = queueAccumulators.get(key);
        const isFinalTarget = finalTargetKeys.has(key);
        if (!queueAccumulator && !isFinalTarget) {
          continue;
        }

        if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_STARTED) {
          if (!isStepAttemptKind(event.attemptKind)) {
            continue;
          }
          queueAccumulator?.recordAttemptStart(
            event.attempt,
            event.attemptKind,
            event.startReason
          );
          if (isFinalTarget) {
            finalAccumulator.recordAttemptStart(
              event.attempt,
              event.attemptKind,
              event.startReason
            );
            const loopIndex = getFinalLoopIndex(event.attempt.target);
            if (loopIndex > latestFinalLoopIndex) {
              latestFinalLoopIndex = loopIndex;
              latestFinalLoop = new ProjectionAccumulator(event.attempt.target);
            }
            if (loopIndex === latestFinalLoopIndex) {
              latestFinalLoop?.recordAttemptStart(
                event.attempt,
                event.attemptKind,
                event.startReason
              );
            }
          }
          continue;
        }

        if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_TERMINATED) {
          queueAccumulator?.recordAttemptTermination(
            event.attempt,
            event.terminalState,
            event.reason
          );
          if (isFinalTarget) {
            finalAccumulator.recordAttemptTermination(
              event.attempt,
              event.terminalState,
              event.reason
            );
            if (
              getFinalLoopIndex(event.attempt.target) === latestFinalLoopIndex
            ) {
              latestFinalLoop?.recordAttemptTermination(
                event.attempt,
                event.terminalState,
                event.reason
              );
            }
          }
          continue;
        }

        if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.SCRIPT_EXECUTION) {
          queueAccumulator?.recordScriptOutput(
            event.attempt,
            event.scriptOutput
          );
          if (isFinalTarget) {
            finalAccumulator.recordScriptOutput(
              event.attempt,
              event.scriptOutput
            );
            if (
              getFinalLoopIndex(event.attempt.target) === latestFinalLoopIndex
            ) {
              latestFinalLoop?.recordScriptOutput(
                event.attempt,
                event.scriptOutput
              );
            }
          }
          continue;
        }

        if (
          event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_EVENTS ||
          event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.OUTPUT
        ) {
          const events =
            event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_EVENTS
              ? event.events
              : (event.attempt.output.structured?.events ?? []);
          const normalizedEvents = normalizeCliEvents(events);
          const addFiles = (accumulator: ProjectionAccumulator): void => {
            for (const cliEvent of normalizedEvents) {
              const fileChange = this.getFileChange(
                cliEvent,
                options,
                manifestPath
              );
              if (fileChange) {
                accumulator.recordFileChange(fileChange);
              }
            }
          };
          queueAccumulator && addFiles(queueAccumulator);
          if (isFinalTarget) {
            addFiles(finalAccumulator);
            if (
              getFinalLoopIndex(event.attempt.target) === latestFinalLoopIndex
            ) {
              latestFinalLoop && addFiles(latestFinalLoop);
            }
          }
        }
      }
    } catch (error) {
      Log.error(
        "[RunOutputResolver] Unable to read run output projection history",
        error
      );
      return this.createEmptyProjection(
        queueTargets,
        finalStepTargets,
        new Map<string, ProjectionAccumulator>()
      ).projection;
    }

    for (const [key, accumulator] of queueAccumulators) {
      projection.targets.set(key, accumulator.toProjection());
    }
    if (finalStepTargets.length > 0) {
      projection.finalStep = {
        passCount: finalAccumulator.passCount,
        attempts: finalAccumulator.attempts,
        filesChanged: finalAccumulator.toFileChanges(),
        ...(latestFinalLoop
          ? { latestPass: latestFinalLoop.toProjection() }
          : {}),
      };
    }
    projection.subWorkflowRuns = subWorkflowRuns;
    return projection;
  }

  private createEmptyProjection(
    queueTargets: readonly OutputExecutionTarget[],
    finalStepTargets: readonly OutputExecutionTarget[],
    accumulators: Map<string, ProjectionAccumulator>
  ): {
    projection: RunOutputProjection;
    accumulators: Map<string, ProjectionAccumulator>;
  } {
    for (const target of queueTargets) {
      const key = outputTargetKey(target);
      if (!accumulators.has(key)) {
        accumulators.set(key, new ProjectionAccumulator(target));
      }
    }
    return {
      projection: {
        subWorkflowRuns: [],
        targets: new Map(
          [...accumulators].map(([key, accumulator]) => [
            key,
            accumulator.toProjection(),
          ])
        ),
        ...(finalStepTargets.length > 0
          ? {
              finalStep: {
                passCount: 0,
                attempts: 0,
                filesChanged: [],
              },
            }
          : {}),
      },
      accumulators,
    };
  }

  private getFileChange(
    event: CliEvent,
    options: RunOutputProjectionOptions,
    manifestPath: string
  ): FileChangeObservation | undefined {
    const operation = getFileChangeOperation(event);
    if (!operation) {
      return undefined;
    }
    const data = event.data as FileWriteData | FileEditData | FileDeleteData;
    if (!data.path) {
      return undefined;
    }

    const workspaceRoots = [
      options.workspaceRoot,
      ...(options.workspaceRoots ?? []),
    ].map((root) => path.resolve(root));
    const approvedExternalRoots = (options.approvedExternalRoots ?? []).map(
      (root) => path.resolve(root)
    );
    const candidate = path.resolve(
      options.workspaceRoot,
      data.path.replace(/\\/g, path.sep)
    );
    const access = evaluateFileAccess(candidate, {
      workspaceRoots,
      approvedExternalRoots,
    });
    if (!access.allowed || !access.matchedRoot) {
      Log.trace(
        `[RunOutputResolver] Ignoring unscoped file event in run projection (${manifestPath})`
      );
      return undefined;
    }

    const normalizedPath =
      access.reason === RUN_FILE_CHANGE_SCOPES.WORKSPACE
        ? toPortableRelativePath(access.matchedRoot, candidate)
        : candidate;
    return {
      key: `${operation}:${candidate}`,
      path: normalizedPath,
      scope:
        access.reason === RUN_FILE_CHANGE_SCOPES.WORKSPACE
          ? RUN_FILE_CHANGE_SCOPES.WORKSPACE
          : RUN_FILE_CHANGE_SCOPES.EXTERNAL,
      operation,
      failed: data.success === false,
    };
  }

  private getPriorContextFileChanges(
    events: readonly CliEvent[],
    options: RunOutputProjectionOptions,
    manifestPath: string
  ): PriorContextFileChange[] {
    const projection = new ProjectionAccumulator();
    const changes = new Map<string, PriorContextFileChange>();
    for (const event of normalizeCliEvents(events)) {
      const observation = this.getFileChange(event, options, manifestPath);
      if (
        !observation?.path ||
        !observation.scope ||
        !observation.operation ||
        observation.failed
      )
        continue;
      projection.recordFileChange(observation);
      const key = `${observation.scope}:${observation.path}`;
      const data = event.data as FileEditData | FileWriteData | FileDeleteData;
      let added = 0;
      let removed = 0;
      if (event.type === CLI_EVENT_TYPES.FILE_EDIT) {
        const edit = data as FileEditData;
        if (edit.structuredPatch?.length)
          ({ added, removed } = countStructuredPatchChanges(
            edit.structuredPatch
          ));
        else
          ({ added, removed } = countUnifiedDiffChanges(
            formatEditDiff(edit) ?? ""
          ));
      } else if (event.type === CLI_EVENT_TYPES.FILE_WRITE) {
        ({ added } = countUnifiedDiffChanges(
          formatCreatedFileDiff(data as FileWriteData)
        ));
      }
      mergePriorFileChange(changes, key, {
        path: observation.path,
        operation: observation.operation,
        added,
        removed,
      });
    }
    const projectedPaths = new Set(
      projection
        .toFileChanges()
        .map((change) => `${change.scope}:${change.path}`)
    );
    return [...changes.entries()]
      .filter(([key]) => projectedPaths.has(key))
      .map(([, change]) => change);
  }

  /**
   * Resolve prior-context items from the timeline rather than mutable working
   * file runtime fields. Callers pass only the active prompt range, keeping the
   * retained response set proportional to the context actually requested.
   */
  async resolvePriorContextItems(
    manifestPath: string,
    contexts: readonly PriorContextRequest[],
    allPrompts: readonly WorkflowStep[],
    groupStartBoundary: number,
    options: RunOutputProjectionOptions,
    visitedSubWorkflows?: Set<string>,
    cutoff?: RunReadCutoff
  ): Promise<PriorContextItem[]> {
    const observed: CutoffObservation = {};
    // Steps with no output are skipped when selecting the most recent N, so
    // previous selectors resolve every earlier candidate before selecting.
    const merged = mergePriorContextReferences(contexts, groupStartBoundary);
    const queueIndices = new Set(merged.queueIndices);
    const explicitQueueIndices = new Set(merged.explicitQueueIndices);

    const targets: OutputExecutionTarget[] = [
      ...[...queueIndices].map((stepIndex) => ({
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex,
      })),
      ...(merged.includeAllFinalSteps || merged.includePreviousFinalStep
        ? await this.getFinalStepTargets(manifestPath, cutoff, observed)
        : []),
    ];
    const requested = new Set(targets.map(outputTargetKey));
    const latestValues = new Map<
      string,
      {
        value: ResolvedRunAttemptValue;
        transcript?: ReturnType<typeof projectPriorContextTranscript>;
        legacyText?: string;
      }
    >();
    const scriptVerdicts = new Map<string, ScriptVerdict>();
    const earlierAttempts = new Map<
      string,
      NonNullable<PriorContextItem["earlierAttempts"]>
    >();
    const attemptHistory = new StepAttemptHistoryAccumulator(targets, {
      retainOutput: false,
    });
    const fileHistory = new Map<
      string,
      {
        latest?: {
          identity: ProjectionAttemptIdentity;
          changes: PriorContextFileChange[];
        };
        earlier: Map<string, PriorContextFileChange>;
      }
    >();
    for await (const event of this.streamAttempts(
      manifestPath,
      cutoff,
      observed
    )) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED)
        attemptHistory.record(event);
      if (
        event.kind !== RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED ||
        !isStepAttemptKind(event.attempt.kind ?? TIMELINE_ATTEMPT_KINDS.AI)
      )
        continue;
      const key = outputTargetKey(event.attempt.target);
      if (!requested.has(key)) continue;
      const value = event.attempt;
      const identity: ProjectionAttemptIdentity = {
        target: value.target,
        runIndex: value.runIndex,
        attemptIndex: value.attemptIndex,
        phase: value.phase,
      };
      const changes = this.getPriorContextFileChanges(
        value.output?.structured?.events ?? [],
        options,
        manifestPath
      );
      const structuredEvents = value.output?.structured?.events ?? [];
      const transcript = structuredEvents.length
        ? projectPriorContextTranscript(structuredEvents)
        : undefined;
      const legacyText = structuredEvents.length
        ? undefined
        : getStepOutputText(value, StepOutputTextMode.TRANSCRIPT);
      const scriptVerdict = getStepScriptVerdict(value);
      if (scriptVerdict)
        scriptVerdicts.set(getAttemptKey(value), scriptVerdict);
      const prior = fileHistory.get(key) ?? {
        earlier: new Map<string, PriorContextFileChange>(),
      };
      if (
        !prior.latest ||
        isNewerProjectionAttempt(identity, prior.latest.identity)
      ) {
        if (prior.latest)
          mergePriorFileChanges(prior.earlier, prior.latest.changes);
        prior.latest = { identity, changes };
        latestValues.set(key, {
          value: { ...value, output: undefined },
          transcript,
          legacyText,
        });
      } else if (
        event.continuation &&
        sameProjectionAttempt(prior.latest.identity, value)
      ) {
        // A re-recorded aggregate is cumulative and supersedes the held
        // projection. A follow-up recorded as streamed events only extends
        // it, and one that recorded nothing must not erase the transcript the
        // attempt already settled with.
        const held = latestValues.get(key);
        if (!held || (value.output && !event.appendsOutput)) {
          prior.latest.changes = changes;
          latestValues.set(key, {
            value: { ...value, output: undefined },
            transcript,
            legacyText,
          });
        } else {
          const mergedChanges = new Map<string, PriorContextFileChange>();
          mergePriorFileChanges(mergedChanges, prior.latest.changes);
          mergePriorFileChanges(mergedChanges, changes);
          prior.latest.changes = [...mergedChanges.values()];
          latestValues.set(key, {
            ...held,
            ...(transcript?.length
              ? { transcript: [...(held.transcript ?? []), ...transcript] }
              : {}),
            value: {
              ...foldSettledAttempt(held.value, event),
              output: undefined,
            },
          });
        }
      } else if (!sameProjectionAttempt(prior.latest.identity, value)) {
        mergePriorFileChanges(prior.earlier, changes);
      }
      fileHistory.set(key, prior);
    }
    for (const [key, history] of attemptHistory.histories) {
      const latest = history.selected?.summary;
      if (!latest || history.attempts.length < 2) continue;
      earlierAttempts.set(key, {
        count: history.attempts.length - 1,
        filesChanged: [...(fileHistory.get(key)?.earlier.values() ?? [])],
        attempts: history.attempts.filter((attempt) => attempt !== latest),
        latest,
      });
    }
    const allAttemptFileChanges = new Map<string, PriorContextFileChange[]>();
    for (const [key, history] of fileHistory) {
      const mergedChanges = new Map<string, PriorContextFileChange>();
      mergePriorFileChanges(mergedChanges, [...history.earlier.values()]);
      if (history.latest)
        mergePriorFileChanges(mergedChanges, history.latest.changes);
      allAttemptFileChanges.set(key, [...mergedChanges.values()]);
    }
    const resolved = new Map(
      [...latestValues].map(([key, projected]) => [key, projected.value])
    );
    const resolvedQueueItems = [...queueIndices]
      .sort((left, right) => left - right)
      .flatMap((index): PriorContextItem[] => {
        const value = resolved.get(
          outputTargetKey({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex: index })
        );
        const step = value?.definition?.step ?? allPrompts[index];
        if (!step || !value) return [];
        if (isSubWorkflowStep(step) && value.subWorkflowOutput) {
          return [
            createWorkflowPriorContextItem(
              index,
              step,
              value.subWorkflowOutput,
              merged.detailByQueueIndex.get(index) ?? merged.allQueueDetail
            ),
          ];
        }
        if (isScriptStep(step)) {
          const scriptOutput = value.scriptOutput;
          const text = scriptOutput
            ? [
                scriptOutput.stdout,
                scriptOutput.stderr,
                scriptOutput.exitCode !== undefined
                  ? String(scriptOutput.exitCode)
                  : "",
              ]
                .filter(Boolean)
                .join("\n")
                .trim()
            : (latestValues.get(
                outputTargetKey({
                  kind: FINAL_STEP_PHASES.QUEUE,
                  stepIndex: index,
                })
              )?.legacyText ?? "");
          const scriptVerdict = scriptVerdicts.get(getAttemptKey(value));
          return scriptOutput || text
            ? [
                {
                  index,
                  name: step.name,
                  stepKind: getStepType(step),
                  detail:
                    merged.detailByQueueIndex.get(index) ??
                    merged.allQueueDetail,
                  text,
                  scriptOutput,
                  filesChanged:
                    allAttemptFileChanges.get(
                      outputTargetKey({
                        kind: FINAL_STEP_PHASES.QUEUE,
                        stepIndex: index,
                      })
                    ) ?? [],
                  ...(earlierAttempts.has(
                    outputTargetKey({
                      kind: FINAL_STEP_PHASES.QUEUE,
                      stepIndex: index,
                    })
                  )
                    ? {
                        earlierAttempts: earlierAttempts.get(
                          outputTargetKey({
                            kind: FINAL_STEP_PHASES.QUEUE,
                            stepIndex: index,
                          })
                        ),
                      }
                    : {}),
                  ...(scriptVerdict ? { scriptVerdict } : {}),
                },
              ]
            : [];
        }
        const projected = latestValues.get(
          outputTargetKey({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex: index })
        );
        const transcript = projected?.transcript;
        const text = projected?.legacyText ?? "";
        return transcript?.length || text
          ? [
              {
                index,
                name: step.name,
                stepKind: getStepType(step),
                prompt: getWorkflowStepDisplayText(step),
                detail:
                  merged.detailByQueueIndex.get(index) ?? merged.allQueueDetail,
                filesChanged:
                  allAttemptFileChanges.get(
                    outputTargetKey({
                      kind: FINAL_STEP_PHASES.QUEUE,
                      stepIndex: index,
                    })
                  ) ?? [],
                ...(transcript?.length ? { transcript } : {}),
                ...(text ? { text } : {}),
                ...(earlierAttempts.has(
                  outputTargetKey({
                    kind: FINAL_STEP_PHASES.QUEUE,
                    stepIndex: index,
                  })
                )
                  ? {
                      earlierAttempts: earlierAttempts.get(
                        outputTargetKey({
                          kind: FINAL_STEP_PHASES.QUEUE,
                          stepIndex: index,
                        })
                      ),
                    }
                  : {}),
              },
            ]
          : [];
      });
    const selectedQueueIndices = merged.includeAllQueue
      ? new Set(queueIndices)
      : new Set(explicitQueueIndices);
    if (merged.previousCount > 0) {
      for (const item of resolvedQueueItems.slice(-merged.previousCount)) {
        selectedQueueIndices.add(item.index);
      }
    }
    const queueItems = resolvedQueueItems.filter((item) =>
      selectedQueueIndices.has(item.index)
    );
    const fullPreviousIndices = new Set(
      merged.fullPreviousCount > 0
        ? resolvedQueueItems
            .slice(-merged.fullPreviousCount)
            .map((item) => item.index)
        : []
    );
    const queueDetailForIndex = (index: number): PriorContextDetail =>
      (merged.includeAllQueue &&
        merged.allQueueDetail === PRIOR_CONTEXT_DETAILS.FULL) ||
      merged.detailByQueueIndex.get(index) === PRIOR_CONTEXT_DETAILS.FULL ||
      fullPreviousIndices.has(index)
        ? PRIOR_CONTEXT_DETAILS.FULL
        : PRIOR_CONTEXT_DETAILS.SUMMARY;
    for (const item of resolvedQueueItems)
      item.detail = queueDetailForIndex(item.index);
    const finalItems = [...resolved.values()]
      .filter(
        (value) =>
          value.target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
          (cutoff?.finalStepPassesVisible === undefined ||
            value.target.loopIndex < cutoff.finalStepPassesVisible)
      )
      .sort(
        (left, right) =>
          (left.target as { loopIndex: number }).loopIndex -
          (right.target as { loopIndex: number }).loopIndex
      )
      .flatMap((value): PriorContextItem[] => {
        const index = (value.target as { loopIndex: number }).loopIndex;
        const scriptVerdict = scriptVerdicts.get(getAttemptKey(value));
        const step = value.definition?.step;
        const targetKey = outputTargetKey(value.target);
        const common = {
          index,
          stepKind: step ? getStepType(step) : STEP_TYPES.PROMPT,
          type: PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP,
          // Set below, once the latest pass with output is known.
          detail: merged.allFinalStepsDetail,
          filesChanged: allAttemptFileChanges.get(targetKey) ?? [],
          ...(earlierAttempts.has(targetKey)
            ? { earlierAttempts: earlierAttempts.get(targetKey) }
            : {}),
          ...(scriptVerdict ? { scriptVerdict } : {}),
        };
        if (step && isScriptStep(step) && value.scriptOutput)
          return [{ ...common, scriptOutput: value.scriptOutput }];
        if (step && isSubWorkflowStep(step) && value.subWorkflowOutput)
          return [
            createWorkflowPriorContextItem(
              index,
              step,
              value.subWorkflowOutput,
              common.detail,
              { ...common, type: PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP }
            ),
          ];
        const projected = latestValues.get(targetKey);
        const transcript = projected?.transcript;
        const text = projected?.legacyText ?? "";
        return transcript?.length || text
          ? [
              {
                ...common,
                ...(step && isPromptStep(step) ? { prompt: step.prompt } : {}),
                ...(transcript?.length ? { transcript } : {}),
                ...(text ? { text } : {}),
              },
            ]
          : [];
      });
    // `$allFinalStep` selects every pass and `$finalStep` only the latest, so
    // the latest pass is full when either selector asks for full.
    finalItems.forEach((item, position) => {
      const isLatest = position === finalItems.length - 1;
      item.detail =
        merged.allFinalStepsDetail === PRIOR_CONTEXT_DETAILS.FULL ||
        (isLatest &&
          merged.includePreviousFinalStep &&
          merged.finalStepDetail === PRIOR_CONTEXT_DETAILS.FULL)
          ? PRIOR_CONTEXT_DETAILS.FULL
          : PRIOR_CONTEXT_DETAILS.SUMMARY;
    });
    const selectedFinalItems = merged.includeAllFinalSteps
      ? finalItems
      : merged.includePreviousFinalStep
        ? finalItems.slice(-1)
        : [];
    // Runs reached through the cut run's workflow steps are bounded by the
    // moment the cut run was cut, not by their own (unrelated) sequences.
    const childCutoff: RunReadCutoff | undefined =
      cutoff && observed.timestampMs !== undefined
        ? { maxTimestampMs: observed.timestampMs }
        : cutoff
          ? { maxTimestampMs: cutoff.maxTimestampMs }
          : undefined;
    return this.resolveSubWorkflowChildren(
      deduplicatePriorContextItems([...queueItems, ...selectedFinalItems]),
      options,
      visitedSubWorkflows ??
        new Set([
          subWorkflowVisitKeyFromManifest(manifestPath, options.workspaceRoot),
        ]),
      childCutoff,
      manifestPath
    );
  }

  private async resolveSubWorkflowChildren(
    items: PriorContextItem[],
    options: RunOutputProjectionOptions,
    visited: Set<string>,
    cutoff: RunReadCutoff | undefined,
    parentManifestPath: string
  ): Promise<PriorContextItem[]> {
    const parent = runAddressOfManifest(
      options.workspaceRoot,
      parentManifestPath
    );
    for (const item of items) {
      if (!item.subWorkflow) continue;
      // A step that failed before a child run existed has no child to read.
      const childAddress = childRunOfSettlement(
        parent,
        item.subWorkflow.output
      );
      if (!childAddress) continue;
      item.subWorkflow.childRun = childAddress;
      try {
        const visitKey = runAddressVisitKey(childAddress);
        if (visited.has(visitKey)) {
          Log.warn(`[RunOutputResolver] Sub-workflow cycle at ${visitKey}`);
          continue;
        }
        const childManifestPath = WorkflowPaths.runAddressManifestPath(
          options.workspaceRoot,
          childAddress
        );
        await fs.promises.access(childManifestPath);
        const childVisited = new Set(visited);
        childVisited.add(visitKey);
        item.subWorkflow.children = await this.resolveAllPriorContextItems(
          childManifestPath,
          options,
          item.detail,
          childVisited,
          cutoff
        );
        for (const child of item.subWorkflow.children)
          child.containingRun = childAddress;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          Log.debug(
            `[RunOutputResolver] Child run unavailable: ${String(error)}`
          );
        } else {
          Log.warn(
            `[RunOutputResolver] Child run unreadable: ${String(error)}`
          );
        }
      }
    }
    return items;
  }

  /** Read a whole terminal source run through the timeline reader. */
  async resolveAllPriorContextItems(
    manifestPath: string,
    options: RunOutputProjectionOptions,
    detail: PriorContextDetail = PRIOR_CONTEXT_DETAILS.FULL,
    visitedSubWorkflows?: Set<string>,
    cutoff?: RunReadCutoff
  ): Promise<PriorContextItem[]> {
    const queueIndices = new Set<number>();
    for await (const event of this.stream(manifestPath, cutoff)) {
      if (
        event.kind !== RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUN_TERMINATED &&
        event.kind !== RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUNTIME_TRANSITION &&
        event.attempt.target.kind === FINAL_STEP_PHASES.QUEUE
      ) {
        queueIndices.add(event.attempt.target.stepIndex);
      }
    }
    const maxIndex = Math.max(-1, ...queueIndices);
    return this.resolvePriorContextItems(
      manifestPath,
      [
        { context: PRIOR_CONTEXT_KEYWORDS.ALL, detail },
        { context: PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_ALL, detail },
      ],
      Array.from({ length: maxIndex + 1 }, () => ({
        type: "prompt" as const,
        prompt: "",
      })),
      maxIndex + 1,
      options,
      visitedSubWorkflows ??
        new Set([
          subWorkflowVisitKeyFromManifest(manifestPath, options.workspaceRoot),
        ]),
      cutoff
    );
  }

  /** Narrow manifest access for address authorization without exposing paths to callers. */
  async getManifest(manifestPath: string) {
    return this.recorder.readManifest(manifestPath);
  }

  private async getFinalStepTargets(
    manifestPath: string,
    cutoff?: RunReadCutoff,
    observed?: CutoffObservation
  ): Promise<OutputExecutionTarget[]> {
    const targets = new Map<string, OutputExecutionTarget>();
    for await (const event of this.stream(manifestPath, cutoff, observed)) {
      if (
        event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUN_TERMINATED ||
        event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.RUNTIME_TRANSITION
      )
        continue;
      if (event.attempt.target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
        targets.set(
          outputTargetKey(event.attempt.target),
          event.attempt.target
        );
      }
    }
    return [...targets.values()];
  }

  private createAttemptReference(
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    definitionRevision: number | undefined,
    activeDefinition: ResolvedAttemptDefinition | undefined,
    phase?: ExecutionPhase
  ): ResolvedRunAttempt {
    const definition =
      definitionRevision !== undefined &&
      activeDefinition?.definitionRevision === definitionRevision
        ? {
            ...activeDefinition,
            step: resolveStep(activeDefinition.definition, target),
          }
        : undefined;
    return { target, runIndex, attemptIndex, phase, definition };
  }
}

/** Apply a {@link RunReadCutoff} to an ordered event stream. */
async function* applyReadCutoff(
  events: AsyncIterable<WorkflowTimelineEvent>,
  cutoff: RunReadCutoff,
  observed?: CutoffObservation
): AsyncGenerator<WorkflowTimelineEvent, void, undefined> {
  for await (const event of events) {
    if (
      (cutoff.maxSequence !== undefined &&
        event.sequence > cutoff.maxSequence) ||
      (cutoff.maxTimestampMs !== undefined &&
        event.timestampMs > cutoff.maxTimestampMs)
    ) {
      return;
    }
    if (
      cutoff.maxDefinitionRevision !== undefined &&
      event.eventType === TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED &&
      event.payload.definitionRevision > cutoff.maxDefinitionRevision
    ) {
      continue;
    }
    if (observed) observed.timestampMs = event.timestampMs;
    yield event;
  }
}

interface FileChangeObservation {
  key: string;
  path?: string;
  scope?: RunFileChangeScope;
  operation?: RunFileChangeOperation;
  failed: boolean;
}

interface ProjectionAttemptIdentity {
  target: OutputExecutionTarget;
  runIndex: number;
  attemptIndex: number;
  phase?: ExecutionPhase;
}

class ProjectionAccumulator {
  private readonly fileChanges = new Map<
    string,
    {
      path: string;
      scope: RunFileChangeScope;
      operation: RunFileChangeOperation;
      failed: boolean;
    }
  >();
  private latestIdentity: ProjectionAttemptIdentity | undefined;
  private latestAttempt: RunLatestAttemptProjection | undefined;
  private latestAttemptKind: TimelineAttemptKind | undefined;
  private latestScriptOutput: ScriptRuntimeOutput | undefined;

  attempts = 0;
  passCount = 0;

  constructor(private target?: OutputExecutionTarget) {}

  recordAttemptStart(
    attempt: ResolvedRunAttempt,
    kind: TimelineAttemptKind,
    startReason: TimelineAttemptStartReason
  ): void {
    this.target ??= attempt.target;
    this.attempts++;
    if (attempt.target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
      this.passCount = Math.max(this.passCount, attempt.target.loopIndex + 1);
    }

    const candidate: ProjectionAttemptIdentity = {
      target: attempt.target,
      runIndex: attempt.runIndex,
      attemptIndex: attempt.attemptIndex,
      phase: attempt.phase,
    };
    if (
      !this.latestIdentity ||
      isNewerProjectionAttempt(candidate, this.latestIdentity)
    ) {
      this.latestIdentity = candidate;
      this.latestAttemptKind = kind;
      this.latestScriptOutput = undefined;
      this.latestAttempt = {
        number: this.attempts,
        startReason,
      };
    }
  }

  recordAttemptTermination(
    attempt: ResolvedRunAttempt,
    terminalState: TimelineAttemptTerminalState,
    terminalReason?: string
  ): void {
    if (this.isLatestAttempt(attempt) && this.latestAttempt) {
      this.latestAttempt.terminalState = terminalState;
      this.latestAttempt.terminalReason = terminalReason;
    }
  }

  recordWorkflowAttempt(
    attempt: ResolvedRunAttempt,
    terminalState: TimelineAttemptTerminalState
  ): void {
    this.recordAttemptStart(
      attempt,
      TIMELINE_ATTEMPT_KINDS.AI,
      TIMELINE_ATTEMPT_START_REASONS.INITIAL
    );
    this.recordAttemptTermination(attempt, terminalState);
  }

  recordScriptOutput(
    attempt: ResolvedRunAttempt,
    scriptOutput: ScriptRuntimeOutput
  ): void {
    if (
      this.isLatestAttempt(attempt) &&
      this.latestAttemptKind === TIMELINE_ATTEMPT_KINDS.SCRIPT
    ) {
      this.latestScriptOutput = scriptOutput;
    }
  }

  recordFileChange(observation: FileChangeObservation): void {
    if (!observation.path || !observation.scope || !observation.operation) {
      return;
    }
    const existing = this.fileChanges.get(observation.key);
    if (existing) {
      existing.failed ||= observation.failed;
      if (!observation.failed) {
        existing.failed = false;
      }
      return;
    }
    this.fileChanges.set(observation.key, {
      path: observation.path,
      scope: observation.scope,
      operation: observation.operation,
      failed: observation.failed,
    });
  }

  toFileChanges(): RunFileChangeProjection[] {
    const changes = new Map<
      string,
      {
        path: string;
        scope: RunFileChangeScope;
        operations: Set<RunFileChangeOperation>;
      }
    >();
    for (const change of this.fileChanges.values()) {
      if (change.failed) {
        continue;
      }
      const key = `${change.scope}:${change.path}`;
      const existing = changes.get(key);
      if (existing) {
        existing.operations.add(change.operation);
      } else {
        changes.set(key, {
          path: change.path,
          scope: change.scope,
          operations: new Set([change.operation]),
        });
      }
    }
    return [...changes.values()].map((change) => ({
      path: change.path,
      scope: change.scope,
      operations: [...change.operations],
    }));
  }

  toProjection(): RunAttemptProjection {
    if (!this.target) {
      throw new Error("A target is required for an attempt projection");
    }
    return {
      target: this.target,
      attempts: this.attempts,
      ...(this.latestAttempt
        ? { latestAttempt: { ...this.latestAttempt } }
        : {}),
      filesChanged: this.toFileChanges(),
      ...(this.latestScriptOutput
        ? { scriptOutput: this.latestScriptOutput }
        : {}),
    };
  }

  private isLatestAttempt(attempt: ResolvedRunAttempt): boolean {
    return Boolean(
      this.latestIdentity && sameProjectionAttempt(this.latestIdentity, attempt)
    );
  }
}

function getFileChangeOperation(
  event: CliEvent
): RunFileChangeOperation | undefined {
  switch (event.type) {
    case CLI_EVENT_TYPES.FILE_WRITE:
      return DIFF_CHANGE_TYPES.CREATED;
    case CLI_EVENT_TYPES.FILE_EDIT:
      return DIFF_CHANGE_TYPES.MODIFIED;
    case CLI_EVENT_TYPES.FILE_DELETE:
      return DIFF_CHANGE_TYPES.DELETED;
    default:
      return undefined;
  }
}

function netFileOperation(
  previous: PriorContextFileChange["operation"],
  next: PriorContextFileChange["operation"]
): PriorContextFileChange["operation"] | undefined {
  if (
    previous === DIFF_CHANGE_TYPES.CREATED &&
    next === DIFF_CHANGE_TYPES.DELETED
  )
    return undefined;
  if (
    previous === DIFF_CHANGE_TYPES.DELETED &&
    next === DIFF_CHANGE_TYPES.CREATED
  )
    return DIFF_CHANGE_TYPES.MODIFIED;
  if (previous === DIFF_CHANGE_TYPES.CREATED) return DIFF_CHANGE_TYPES.CREATED;
  if (next === DIFF_CHANGE_TYPES.DELETED) return DIFF_CHANGE_TYPES.DELETED;
  return previous;
}

/** Fold one file change into a net per-file entry (create+delete drops it). */
function mergePriorFileChange(
  target: Map<string, PriorContextFileChange>,
  key: string,
  change: PriorContextFileChange
): void {
  const existing = target.get(key);
  const operation = existing
    ? netFileOperation(existing.operation, change.operation)
    : change.operation;
  if (!operation) target.delete(key);
  else
    target.set(key, {
      path: change.path,
      operation,
      added: (existing?.added ?? 0) + change.added,
      removed: (existing?.removed ?? 0) + change.removed,
    });
}

function mergePriorFileChanges(
  target: Map<string, PriorContextFileChange>,
  changes: readonly PriorContextFileChange[]
): void {
  for (const change of changes)
    mergePriorFileChange(target, change.path, change);
}

function getFinalLoopIndex(target: OutputExecutionTarget): number {
  return target.kind === FINAL_STEP_PHASES.FINAL_STEP ? target.loopIndex : -1;
}

function sameProjectionAttempt(
  identity: ProjectionAttemptIdentity,
  attempt: ResolvedRunAttempt
): boolean {
  return (
    identity.runIndex === attempt.runIndex &&
    identity.attemptIndex === attempt.attemptIndex &&
    (identity.phase === undefined ||
      attempt.phase === undefined ||
      identity.phase === attempt.phase) &&
    outputTargetKey(identity.target) === outputTargetKey(attempt.target)
  );
}

function isNewerProjectionAttempt(
  candidate: ProjectionAttemptIdentity,
  existing: ProjectionAttemptIdentity
): boolean {
  return (
    candidate.runIndex > existing.runIndex ||
    (candidate.runIndex === existing.runIndex &&
      (candidate.attemptIndex > existing.attemptIndex ||
        (candidate.attemptIndex === existing.attemptIndex &&
          candidate.phase !== existing.phase)))
  );
}

function toPortableRelativePath(root: string, candidate: string): string {
  return path.relative(root, candidate).replace(/\\/g, "/");
}

function lifecycleRecord(
  event:
    | AttemptStartedEvent
    | AttemptTerminatedEvent
    | ScriptExecutionRecordedEvent
    | SubWorkflowSettledEvent
): RunAttemptLifecycleRecord {
  return {
    target: event.target,
    runIndex: event.runIndex,
    attemptIndex: event.attemptIndex,
    ...(event.phase !== undefined ? { phase: event.phase } : {}),
    timestampMs: event.timestampMs,
  };
}

/**
 * Folds settled attempts into each selected target's attempt list, keeping the
 * value of one attempt per target: `attemptNumber` when given, otherwise the
 * latest. Without `retainOutput` that value carries no output, for callers
 * that project the output themselves as it streams by.
 */
export class StepAttemptHistoryAccumulator {
  readonly histories = new Map<string, StepAttemptHistory>();
  private readonly requested: Set<string>;
  // Attempt identity (no phase) → its summary, shared with the history list.
  private readonly summaries = new Map<string, StepAttemptSummary>();
  // An end condition can in principle settle before its step attempt does.
  private readonly pendingVerdicts = new Map<string, StepAttemptEndCondition>();

  constructor(
    targets: readonly OutputExecutionTarget[],
    private readonly options: { attemptNumber?: number; retainOutput: boolean }
  ) {
    this.requested = new Set(targets.map(outputTargetKey));
  }

  record(
    event: Extract<
      RunOutputResolverAttemptEvent,
      { kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED }
    >
  ): void {
    const value = event.attempt;
    const targetKey = outputTargetKey(value.target);
    if (!this.requested.has(targetKey)) return;
    const identityKey = outputAttemptKey(
      value.target,
      value.runIndex,
      value.attemptIndex
    );

    if (!isStepAttemptKind(value.kind ?? TIMELINE_ATTEMPT_KINDS.AI)) {
      const endCondition = getEndConditionSummary(value);
      if (!endCondition) return;
      const summary = this.summaries.get(identityKey);
      if (summary) summary.endCondition = endCondition;
      else this.pendingVerdicts.set(identityKey, endCondition);
      return;
    }

    const history = this.histories.get(targetKey) ?? { attempts: [] };
    this.histories.set(targetKey, history);
    let summary = this.summaries.get(identityKey);
    if (!summary) {
      summary = {
        number: history.attempts.length + 1,
        runIndex: value.runIndex,
        attemptIndex: value.attemptIndex,
        ...(value.startReason ? { startReason: value.startReason } : {}),
        ...(value.prompt ? { prompt: value.prompt } : {}),
        responseTail: { text: "" },
      };
      const endCondition = this.pendingVerdicts.get(identityKey);
      if (endCondition) {
        summary.endCondition = endCondition;
        this.pendingVerdicts.delete(identityKey);
      }
      this.summaries.set(identityKey, summary);
      history.attempts.push(summary);
    }
    if (value.terminalState) summary.terminalState = value.terminalState;
    if (value.terminalReason) summary.terminalReason = value.terminalReason;

    const held =
      history.selected && history.selected.summary === summary
        ? history.selected.value
        : undefined;
    const folded = held ? foldSettledAttempt(held, event) : value;
    // A follow-up recorded after an attempt whose output was not kept only
    // extends its text, so its tail is cut from both.
    summary.responseTail = boundStepAttemptResponseTail(
      (held && this.options.retainOutput) || !event.appendsOutput
        ? stepAttemptResponseText(folded)
        : [summary.responseTail.text, stepAttemptResponseText(value)]
            .filter(Boolean)
            .join("\n")
    );

    const wanted =
      this.options.attemptNumber === undefined
        ? !history.selected ||
          history.selected.summary === summary ||
          isNewerAttempt(value, history.selected.value)
        : summary.number === this.options.attemptNumber;
    if (wanted) {
      history.selected = {
        summary,
        value: this.options.retainOutput
          ? folded
          : { ...folded, output: undefined },
      };
    }
  }
}

/** Size of the condition output kept with an attempt's end-condition verdict. */
const END_CONDITION_OUTPUT_TAIL_BYTES = 512;

/** An end-condition attempt's verdict, or undefined for any other script. */
function getEndConditionSummary(
  value: ResolvedRunAttemptValue
): StepAttemptEndCondition | undefined {
  const verdict = value.output?.scriptVerdict;
  if (value.phase !== EXECUTION_PHASES.END_CONDITION || !verdict) {
    return undefined;
  }
  const output = getStepOutputText(value, StepOutputTextMode.TRANSCRIPT).trim();
  return {
    outcome: verdict.outcome,
    action: verdict.action,
    ...(output
      ? {
          output: boundPriorContextText(
            output,
            END_CONDITION_OUTPUT_TAIL_BYTES,
            PRIOR_CONTEXT_TRUNCATION.TAIL
          ),
        }
      : {}),
  };
}

/** An attempt's reply: the agent's own text, else its whole transcript. */
function stepAttemptResponseText(value: StepOutputSource): string {
  return (
    getStepOutputText(value, StepOutputTextMode.ASSISTANT).trim() ||
    getStepOutputText(value, StepOutputTextMode.TRANSCRIPT).trim()
  );
}

function boundStepAttemptResponseTail(text: string): PriorContextText {
  return boundPriorContextText(
    text,
    PRIOR_CONTEXT_LIMITS.EARLIER_ATTEMPT_RESPONSE_TAIL_BYTES,
    PRIOR_CONTEXT_TRUNCATION.TAIL
  );
}

/**
 * The script step's own verdict. Condition scripts share the step's attempt
 * indices, so only output sourced from the script step itself counts.
 */
function getStepScriptVerdict(
  value: ResolvedRunAttemptValue
): ScriptVerdict | undefined {
  return value.output?.source === SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP
    ? value.output.scriptVerdict
    : undefined;
}

export function getAttemptKey(attempt: ResolvedRunAttempt): string {
  return outputAttemptKey(
    attempt.target,
    attempt.runIndex,
    attempt.attemptIndex,
    attempt.phase
  );
}

export function isNewerAttempt(
  candidate: ResolvedRunAttempt,
  existing: ResolvedRunAttemptValue
): boolean {
  return (
    candidate.runIndex > existing.runIndex ||
    (candidate.runIndex === existing.runIndex &&
      candidate.attemptIndex > existing.attemptIndex)
  );
}

/**
 * Reduce one settled attempt into the value already held for it. A
 * continuation of that same attempt either re-recorded its cumulative output,
 * which supersedes the held output, or recorded only follow-up events, which
 * are appended to it. The prompt, start metadata, and terminal state exist
 * only on the earlier value; anything else replaces the held value outright.
 */
export function foldSettledAttempt(
  existing: ResolvedRunAttemptValue | undefined,
  event: Extract<
    RunOutputResolverAttemptEvent,
    { kind: typeof RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED }
  >
): ResolvedRunAttemptValue {
  const continued = event.attempt;
  if (
    !event.continuation ||
    !existing ||
    getAttemptKey(existing) !== getAttemptKey(continued)
  ) {
    return continued;
  }
  return {
    ...existing,
    definition: continued.definition ?? existing.definition,
    kind: continued.kind ?? existing.kind,
    output:
      event.appendsOutput && existing.output && continued.output
        ? appendFollowUpOutput(existing.output, continued.output)
        : (continued.output ?? existing.output),
    scriptOutput: continued.scriptOutput ?? existing.scriptOutput,
  };
}

function appendFollowUpOutput(
  existing: CliOutput,
  followUp: CliOutput
): CliOutput {
  return {
    ...existing,
    structured: {
      ...existing.structured,
      events: [
        ...(existing.structured?.events ?? []),
        ...(followUp.structured?.events ?? []),
      ],
      metadata: existing.structured?.metadata ?? {},
    },
    ...(followUp.contextWindow || existing.contextWindow
      ? { contextWindow: followUp.contextWindow ?? existing.contextWindow }
      : {}),
  };
}

function resolveStep(
  definition: WorkflowDefinitionSnapshot,
  target: OutputExecutionTarget
): WorkflowStep | undefined {
  return target.kind === FINAL_STEP_PHASES.QUEUE
    ? definition.steps[target.stepIndex]
    : definition.finalStep;
}

function sameAttempt(
  attempt: ResolvedRunAttempt,
  target: OutputExecutionTarget,
  runIndex: number,
  attemptIndex: number
): boolean {
  if (attempt.runIndex !== runIndex || attempt.attemptIndex !== attemptIndex) {
    return false;
  }
  return target.kind === FINAL_STEP_PHASES.QUEUE
    ? attempt.target.kind === target.kind &&
        attempt.target.stepIndex === target.stepIndex
    : attempt.target.kind === target.kind &&
        attempt.target.loopIndex === target.loopIndex;
}
