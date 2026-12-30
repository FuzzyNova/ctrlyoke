import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import { formatChildRunSelector } from "../../utils/ChildRunAddress";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import {
  TIMELINE_EVENT_TYPES,
  type HistorySearchDocument,
  type WorkflowRunManifest,
  type WorkflowTimelineEvent,
} from "../../types/WorkflowTimelineTypes";
import {
  HistoryCandidateExtractor,
  type MatchCandidate,
} from "./HistoryCandidateExtractor";

export interface HistoryRunDocumentBuilderContext {
  manifest: WorkflowRunManifest;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  workflowName: string;
  childPath?: ChildRunPath;
}

export interface HistoryRunDocumentTextProjection {
  text: string;
  textLower: string;
}

export interface HistoryRunDocumentBuildOptions {
  projectCandidate?: (
    candidate: MatchCandidate
  ) => HistoryRunDocumentTextProjection | undefined;
}

export class HistoryRunDocumentBuilder {
  private readonly candidateExtractor: HistoryCandidateExtractor;

  constructor(maxTextLength?: number) {
    this.candidateExtractor = new HistoryCandidateExtractor({
      maxTextLength,
    });
  }

  async buildRunDocuments(
    events: AsyncIterable<WorkflowTimelineEvent>,
    context: HistoryRunDocumentBuilderContext
  ): Promise<HistorySearchDocument[]> {
    const documents: HistorySearchDocument[] = [];
    try {
      for await (const event of events) {
        documents.push(...this.buildEventDocuments(event, context));
      }
    } catch {
      // Do not publish a partial shard after a read/parse failure.
      return [];
    }
    return documents;
  }

  buildEventDocuments(
    event: WorkflowTimelineEvent,
    context: HistoryRunDocumentBuilderContext,
    options: HistoryRunDocumentBuildOptions = {}
  ): HistorySearchDocument[] {
    const target = "target" in event ? event.target : undefined;
    if (!target) {
      return [];
    }

    const outputMetadata =
      event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED
        ? event.payload.cliOutput.structured?.metadata
        : undefined;
    const candidates =
      event.eventType === TIMELINE_EVENT_TYPES.ATTEMPT_STARTED
        ? this.candidateExtractor.collectPromptCandidates(event.payload.prompt)
        : this.collectEventCandidates(event);

    return candidates.flatMap((candidate, candidateIndex) => {
      const textProjection = options.projectCandidate
        ? options.projectCandidate(candidate)
        : {
            text: candidate.text,
            textLower: candidate.text.toLowerCase(),
          };
      if (!textProjection) {
        return [];
      }
      return [
        this.buildDocument(
          context,
          target,
          this.getAttemptIdentity(event),
          event.sequence,
          event.timestampMs,
          candidate,
          candidateIndex,
          textProjection,
          outputMetadata
        ),
      ];
    });
  }

  private collectEventCandidates(
    event: WorkflowTimelineEvent
  ): MatchCandidate[] {
    switch (event.eventType) {
      case TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED:
        return this.candidateExtractor.collectCliOutputCandidates(
          event.payload.cliOutput
        );
      case TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED:
        return this.candidateExtractor.collectStructuredEventsCandidates(
          event.payload.events
        );
      case TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED:
        return this.candidateExtractor.collectScriptExecutionCandidates(
          event.payload,
          event.phase
        );
      case TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED:
        return [
          ...(event.payload.child
            ? [formatChildRunSelector([event.payload.child])]
            : []),
          event.payload.outcome.status,
          event.payload.outcome.failureMessage,
        ].flatMap((text) =>
          text ? this.candidateExtractor.collectStatusCandidates(text) : []
        );
      case TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED:
        return this.candidateExtractor.collectStatusCandidates(
          event.payload.statusMessage.message
        );
      case TIMELINE_EVENT_TYPES.ATTEMPT_STARTED:
        return [];
      default:
        return [];
    }
  }

  private getAttemptIdentity(
    event: WorkflowTimelineEvent
  ): { runIndex: number; attemptIndex: number } | undefined {
    switch (event.eventType) {
      case TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED:
      case TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED:
      case TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED:
      case TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED:
      case TIMELINE_EVENT_TYPES.ATTEMPT_STARTED:
      case TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED:
        return event.attemptIndex === undefined
          ? undefined
          : {
              runIndex: event.runIndex ?? 0,
              attemptIndex: event.attemptIndex,
            };
      default:
        return undefined;
    }
  }

  private buildDocument(
    context: HistoryRunDocumentBuilderContext,
    target: OutputExecutionTarget,
    attemptIdentity: { runIndex: number; attemptIndex: number } | undefined,
    sequence: number,
    timestampMs: number,
    candidate: MatchCandidate,
    candidateIndex: number,
    textProjection: HistoryRunDocumentTextProjection,
    outputMetadata?: {
      harness?: string;
      model?: string;
      sessionId?: string;
    }
  ): HistorySearchDocument {
    const { manifest, workflowKey, runRef, workflowName } = context;
    return {
      id: [
        workflowKey,
        runRef,
        ...(context.childPath
          ? [formatChildRunSelector(context.childPath)]
          : []),
        manifest.runId,
        sequence,
        `${candidate.eventKind}:${candidate.matchField}`,
        candidateIndex,
      ].join(":"),
      workflowKey,
      runRef,
      ...(context.childPath ? { childPath: context.childPath } : {}),
      workflowName,
      runId: manifest.runId,
      startedAt: manifest.startedAt,
      executionState: manifest.executionState,
      target,
      ...(attemptIdentity ?? {}),
      sequence,
      timestampMs,
      eventKind: candidate.eventKind,
      matchField: candidate.matchField,
      text: textProjection.text,
      textLower: textProjection.textLower,
      filePath: candidate.filePath,
      harness: outputMetadata?.harness,
      model: outputMetadata?.model,
      sessionId: outputMetadata?.sessionId,
    };
  }
}
