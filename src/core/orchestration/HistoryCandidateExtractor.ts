import {
  historyEventKindForCliEventType,
  SCRIPT_EVENT_KIND_BY_SOURCE,
} from "../../utils/HistoryEventKinds";
import {
  getBackgroundTaskLabel,
  getBackgroundWorkHoldHeadline,
  getBackgroundWorkAbandonedNotice,
} from "../../utils/BackgroundWorkHoldText";
import type {
  AskUserQuestionData,
  BackgroundWorkHoldData,
  BackgroundWorkAbandonedData,
} from "../../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  HISTORY_EVENT_KINDS,
  HISTORY_MATCH_FIELDS,
  EXECUTION_PHASES,
} from "../../types/DashboardConstants";
import type { CliOutput, CliEvent } from "../../types/WebviewMessageTypes";
import type {
  HistoryEventKind,
  HistoryMatchField,
} from "../../types/WorkflowTimelineTypes";

export interface MatchCandidate {
  eventKind: HistoryEventKind;
  matchField: HistoryMatchField;
  text: string;
  filePath?: string;
}

export interface HistoryCandidateExtractorOptions {
  maxTextLength?: number;
}

export class HistoryCandidateExtractor {
  constructor(
    private readonly options: HistoryCandidateExtractorOptions = {}
  ) {}

  collectCliOutputCandidates(cliOutput: CliOutput): MatchCandidate[] {
    const scriptEventKind = cliOutput.source
      ? SCRIPT_EVENT_KIND_BY_SOURCE[cliOutput.source]
      : undefined;
    const candidates: MatchCandidate[] = [
      ...this.toCandidate(
        scriptEventKind ?? HISTORY_EVENT_KINDS.CLI_COMMAND,
        HISTORY_MATCH_FIELDS.COMMAND,
        cliOutput.cliCommand
      ),
    ];

    candidates.push(
      ...this.collectStructuredEventsCandidates(cliOutput.structured?.events)
    );

    return candidates;
  }

  /**
   * Structured CLI events also arrive outside a `CliOutput` snapshot — see
   * `CliOutputEventsAppendedEvent`, whose streamed deltas are folded into the
   * rendered output the same way a completed `cliOutput.structured.events`
   * snapshot is (`OutputHistoryTimelineAdapter`'s `StreamingCliOutputAccumulator`).
   * Exposed separately so callers indexing that event type reuse the exact
   * same per-event candidate extraction instead of duplicating it.
   */
  collectStructuredEventsCandidates(
    events: CliEvent[] | undefined
  ): MatchCandidate[] {
    return (events ?? []).flatMap((event) =>
      this.collectStructuredEventCandidates(event)
    );
  }

  collectStatusCandidates(message: string): MatchCandidate[] {
    return this.toCandidate(
      HISTORY_EVENT_KINDS.STATUS,
      HISTORY_MATCH_FIELDS.CONTENT,
      message
    );
  }

  collectPromptCandidates(prompt: string): MatchCandidate[] {
    return this.toCandidate(
      HISTORY_EVENT_KINDS.PROMPT,
      HISTORY_MATCH_FIELDS.CONTENT,
      prompt
    );
  }

  collectScriptExecutionCandidates(
    scriptOutput: { stdout: string; stderr: string },
    phase?: string
  ): MatchCandidate[] {
    const eventKind =
      phase === EXECUTION_PHASES.PRE_CONDITION
        ? HISTORY_EVENT_KINDS.PRE_CONDITION
        : phase === EXECUTION_PHASES.END_CONDITION
          ? HISTORY_EVENT_KINDS.END_CONDITION
          : HISTORY_EVENT_KINDS.SCRIPT;
    return [scriptOutput.stdout, scriptOutput.stderr].flatMap((text) =>
      this.toCandidate(eventKind, HISTORY_MATCH_FIELDS.OUTPUT, text)
    );
  }

  private collectStructuredEventCandidates(event: CliEvent): MatchCandidate[] {
    const candidates: MatchCandidate[] = [];
    switch (event.type) {
      case CLI_EVENT_TYPES.TEXT:
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.RESPONSE,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.getStringValue((event.data as { text?: unknown }).text)
          )
        );
        break;
      case CLI_EVENT_TYPES.USER_STEER:
      case CLI_EVENT_TYPES.TERMINAL_OUTPUT:
        candidates.push(
          ...this.toCandidate(
            historyEventKindForCliEventType(event.type)!,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.getStringValue((event.data as { text?: unknown }).text)
          )
        );
        break;
      case CLI_EVENT_TYPES.ASK_USER_QUESTION: {
        const data = event.data as AskUserQuestionData;
        for (const question of data.questions ?? []) {
          candidates.push(
            ...this.toCandidate(
              HISTORY_EVENT_KINDS.QUESTION,
              HISTORY_MATCH_FIELDS.CONTENT,
              question.question
            )
          );
          for (const answer of [
            question.answer,
            question.notes,
            question.answerPreview,
          ]) {
            candidates.push(
              ...this.toCandidate(
                HISTORY_EVENT_KINDS.QUESTION,
                HISTORY_MATCH_FIELDS.RESPONSE,
                answer
              )
            );
          }
        }
        for (const answer of [data.declined?.reason, data.declined?.feedback]) {
          candidates.push(
            ...this.toCandidate(
              HISTORY_EVENT_KINDS.QUESTION,
              HISTORY_MATCH_FIELDS.RESPONSE,
              answer
            )
          );
        }
        break;
      }
      case CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD:
      case CLI_EVENT_TYPES.BACKGROUND_WORK_ABANDONED: {
        const data = event.data as
          BackgroundWorkHoldData | BackgroundWorkAbandonedData;
        const tasks = data.pendingTasks ?? [];
        const headline =
          event.type === CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD
            ? getBackgroundWorkHoldHeadline(data as BackgroundWorkHoldData)
            : getBackgroundWorkAbandonedNotice(tasks);
        candidates.push(...this.collectStatusCandidates(headline));
        for (const task of tasks) {
          const label = getBackgroundTaskLabel(task);
          for (const text of [label.name, label.meta, label.command]) {
            if (text) candidates.push(...this.collectStatusCandidates(text));
          }
        }
        break;
      }
      case CLI_EVENT_TYPES.THINKING:
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.THINKING,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.getStringValue((event.data as { text?: unknown }).text)
          )
        );
        break;
      case CLI_EVENT_TYPES.BASH_COMMAND: {
        const data = event.data as {
          command?: unknown;
          output?: unknown;
          error?: unknown;
        };
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.BASH,
            HISTORY_MATCH_FIELDS.COMMAND,
            this.getStringValue(data.command)
          )
        );
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.BASH,
            HISTORY_MATCH_FIELDS.OUTPUT,
            this.getStringValue(data.output)
          )
        );
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.BASH,
            HISTORY_MATCH_FIELDS.ERROR,
            this.getStringValue(data.error)
          )
        );
        break;
      }
      case CLI_EVENT_TYPES.FILE_READ:
      case CLI_EVENT_TYPES.FILE_WRITE:
      case CLI_EVENT_TYPES.FILE_EDIT:
      case CLI_EVENT_TYPES.FILE_DELETE: {
        const data = event.data as {
          path?: unknown;
          content?: unknown;
          structuredPatch?: unknown;
        };
        const filePath = this.getStringValue(data.path);
        const eventKind = historyEventKindForCliEventType(event.type)!;
        candidates.push(
          ...this.toCandidate(
            eventKind,
            HISTORY_MATCH_FIELDS.PATH,
            filePath,
            filePath
          )
        );
        if (event.type === CLI_EVENT_TYPES.FILE_WRITE) {
          candidates.push(
            ...this.toCandidate(
              eventKind,
              HISTORY_MATCH_FIELDS.CONTENT,
              this.getStringValue(data.content),
              filePath
            )
          );
        }
        if (event.type === CLI_EVENT_TYPES.FILE_EDIT) {
          candidates.push(
            ...this.toCandidate(
              eventKind,
              HISTORY_MATCH_FIELDS.DIFF,
              this.flattenStructuredPatch(data.structuredPatch),
              filePath
            )
          );
        }
        break;
      }
      case CLI_EVENT_TYPES.MCP_TOOL_CALL: {
        const data = event.data as {
          server?: unknown;
          tool?: unknown;
          parameters?: unknown;
        };
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.MCP_TOOL,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.getStringValue(data.server)
          )
        );
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.MCP_TOOL,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.getStringValue(data.tool)
          )
        );
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.MCP_TOOL,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.stringifyValue(data.parameters)
          )
        );
        break;
      }
      case CLI_EVENT_TYPES.TOOL_CALL: {
        const data = event.data as { name?: unknown; parameters?: unknown };
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.TOOL,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.getStringValue(data.name)
          )
        );
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.TOOL,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.stringifyValue(data.parameters)
          )
        );
        break;
      }
      case CLI_EVENT_TYPES.TOOL_RESULT: {
        const result = (
          event.data as {
            result?: { output?: unknown; error?: unknown };
          }
        ).result;
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.TOOL,
            HISTORY_MATCH_FIELDS.OUTPUT,
            this.getStringValue(result?.output)
          )
        );
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.TOOL,
            HISTORY_MATCH_FIELDS.ERROR,
            this.getStringValue(result?.error)
          )
        );
        break;
      }
      case CLI_EVENT_TYPES.WEB_SEARCH: {
        const data = event.data as {
          query?: unknown;
          url?: unknown;
          output?: unknown;
          results?: Array<{ title?: string; snippet?: string; url?: string }>;
        };
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.WEB_SEARCH,
            HISTORY_MATCH_FIELDS.COMMAND,
            this.getStringValue(data.query)
          ),
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.WEB_SEARCH,
            HISTORY_MATCH_FIELDS.COMMAND,
            this.getStringValue(data.url)
          ),
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.WEB_SEARCH,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.getStringValue(data.output)
          )
        );
        for (const result of data.results ?? []) {
          candidates.push(
            ...this.toCandidate(
              HISTORY_EVENT_KINDS.WEB_SEARCH,
              HISTORY_MATCH_FIELDS.CONTENT,
              result.title
            )
          );
          candidates.push(
            ...this.toCandidate(
              HISTORY_EVENT_KINDS.WEB_SEARCH,
              HISTORY_MATCH_FIELDS.CONTENT,
              result.snippet
            )
          );
          candidates.push(
            ...this.toCandidate(
              HISTORY_EVENT_KINDS.WEB_SEARCH,
              HISTORY_MATCH_FIELDS.CONTENT,
              result.url
            )
          );
        }
        break;
      }
      case CLI_EVENT_TYPES.COMPACTION:
        candidates.push(
          ...this.toCandidate(
            HISTORY_EVENT_KINDS.COMPACTION,
            HISTORY_MATCH_FIELDS.CONTENT,
            this.getStringValue((event.data as { summary?: unknown }).summary)
          )
        );
        break;
      default:
        break;
    }

    return candidates;
  }

  private toCandidate(
    eventKind: HistoryEventKind,
    matchField: HistoryMatchField,
    text: string | undefined,
    filePath?: string
  ): MatchCandidate[] {
    if (!text || text.length === 0) {
      return [];
    }
    const maxTextLength = this.options.maxTextLength;
    const capped =
      typeof maxTextLength === "number" && text.length > maxTextLength
        ? text.slice(0, maxTextLength)
        : text;
    return [{ eventKind, matchField, text: capped, filePath }];
  }

  private flattenStructuredPatch(structuredPatch: unknown): string | undefined {
    if (!Array.isArray(structuredPatch)) {
      return undefined;
    }

    const lines = structuredPatch.flatMap((hunk) => {
      if (!hunk || typeof hunk !== "object") {
        return [];
      }
      const hunkLines = (hunk as { lines?: unknown }).lines;
      return Array.isArray(hunkLines)
        ? hunkLines.filter((line): line is string => typeof line === "string")
        : [];
    });

    return lines.length > 0 ? lines.join("\n") : undefined;
  }

  private getStringValue(value: unknown): string | undefined {
    return typeof value === "string" && value.length > 0 ? value : undefined;
  }

  private stringifyValue(value: unknown): string | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (typeof value === "string") {
      return value;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
}
