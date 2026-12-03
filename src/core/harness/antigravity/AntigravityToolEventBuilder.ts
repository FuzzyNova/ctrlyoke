import {
  BashCommandData,
  CliEvent,
  FileEditData,
  FileReadData,
  FileWriteData,
  McpToolCallData,
  ToolCall,
  UnifiedDiffHunk,
  WebSearchData,
  AskUserQuestionData,
  AskUserQuestionEntry,
  AskUserQuestionOption,
} from "../../../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  OPERATION_STATUS,
  SUBAGENT_SPAWN_STATES,
} from "../../../types/DashboardConstants";
import { CliParseUtils } from "../shared/CliParseUtils";
import {
  AntigravityPlannerToolCall,
  AntigravityTranscriptEntry,
} from "./AntigravityTranscriptTypes";
import { isRecord } from "../../../utils/JsonTypeGuards";
import { parseAskUserQuestionOptionRecord } from "../shared/AskUserQuestionPreview";
import {
  ANTIGRAVITY_ENTRY_TYPES,
  ANTIGRAVITY_TOOL_NAMES,
  ANTIGRAVITY_WIRE_VALUES,
  ANTIGRAVITY_FILE_CREATE_TOOL_NAMES,
  ANTIGRAVITY_FILE_READ_TOOL_NAMES,
  ANTIGRAVITY_FILE_WRITE_TOOL_NAMES,
} from "./AntigravityProtocolConstants";

export interface AntigravityToolMapping {
  call?: AntigravityPlannerToolCall;
  result: AntigravityTranscriptEntry;
  timestamp: number;
  eventId?: string;
  toolCallId?: string;
  taskId?: string;
  /**
   * Hunks rebuilt from agy's step database for this result (see
   * `stepDatabasePatchPath`). Absent when the database was unreadable; the
   * builder then falls back to the call's arguments.
   */
  fileEditPatch?: UnifiedDiffHunk[];
}

/**
 * Converts Antigravity's provider-local tool vocabulary into shared CliEvents.
 * Pairing is deliberately kept outside this builder; this class only shapes a
 * call plus its adjacent result, or a result that had no matching call.
 */
export class AntigravityToolEventBuilder {
  static isAskUserQuestionTool(toolName: string | undefined): boolean {
    return toolName?.toLowerCase() === ANTIGRAVITY_TOOL_NAMES.ASK_QUESTION;
  }

  /**
   * The file path whose step-database diff this call's `FILE_EDIT` would use,
   * or `undefined` when the call does not need one. Only agy 1.5+ edits that
   * render as `FILE_EDIT` need it: `edit_file`, whose result has no diff, and
   * `write_file` with `Append`. Pre-1.5 tools carry a diff block in their
   * result, and a create or overwrite stays a snapshot-undone `FILE_WRITE`.
   */
  static stepDatabasePatchPath(
    call: AntigravityPlannerToolCall | undefined
  ): string | undefined {
    if (!call) return undefined;
    const args = call.args ?? {};
    const name = call.name.toLowerCase();
    const needsPatch =
      name === ANTIGRAVITY_TOOL_NAMES.EDIT_FILE ||
      (name === ANTIGRAVITY_TOOL_NAMES.WRITE_FILE && this.isAppend(args));
    return needsPatch ? this.pathArg(args) : undefined;
  }

  static build(mapping: AntigravityToolMapping): CliEvent[] {
    const { call, result, timestamp, eventId, taskId } = mapping;
    const toolName = call?.name ?? this.toolNameFromResult(result);
    const args = call?.args ?? {};
    const normalizedName = toolName.toLowerCase();
    const success = this.resultSucceeded(toolName, result);
    const error = success ? undefined : this.resultError(result);
    const resultText = error || this.stringContent(result);
    const id = taskId ?? eventId;

    if (normalizedName === ANTIGRAVITY_TOOL_NAMES.INVOKE_SUBAGENT) {
      const children = this.parseSubagents(args, resultText);
      return [
        {
          type: CLI_EVENT_TYPES.TOOL_CALL,
          timestamp,
          data: {
            name: toolName,
            parameters: args,
            id: mapping.toolCallId ?? id,
            result: { success, output: resultText || undefined, error },
            subagentSpawn: {
              children,
              state: SUBAGENT_SPAWN_STATES.RUNNING,
            },
          } as ToolCall,
        },
      ];
    }

    if (result.type === ANTIGRAVITY_ENTRY_TYPES.ASK_QUESTION) {
      return [
        this.buildAskUserQuestionCompletedEvent(
          call,
          result,
          mapping.toolCallId,
          timestamp
        ),
      ];
    }

    if (result.status === ANTIGRAVITY_WIRE_VALUES.RUNNING) {
      return [
        {
          type: CLI_EVENT_TYPES.TOOL_CALL,
          timestamp,
          data: {
            name: toolName,
            parameters: args,
            id,
            result: {
              success: true,
              output: resultText || undefined,
            },
          } as ToolCall,
        },
      ];
    }

    if (
      result.type === ANTIGRAVITY_ENTRY_TYPES.RUN_COMMAND ||
      normalizedName === ANTIGRAVITY_TOOL_NAMES.RUN_COMMAND
    ) {
      const exitCode = this.exitCode(toolName, result);
      const command = this.stringArg(args, ["CommandLine", "command", "cmd"]);
      const workingDir = this.stringArg(args, ["Cwd", "cwd", "workingDir"]);
      const { output, stderr } = this.parseCommandOutput(resultText);
      return [
        {
          type: CLI_EVENT_TYPES.BASH_COMMAND,
          timestamp,
          data: {
            command: command ?? "unknown",
            workingDir,
            exitCode,
            output,
            error: error ?? stderr,
            status: success
              ? OPERATION_STATUS.COMPLETED
              : OPERATION_STATUS.FAILED,
          } as BashCommandData,
        },
      ];
    }

    if (
      result.type === ANTIGRAVITY_ENTRY_TYPES.VIEW_FILE ||
      ANTIGRAVITY_FILE_READ_TOOL_NAMES.has(normalizedName)
    ) {
      return [
        {
          type: CLI_EVENT_TYPES.FILE_READ,
          timestamp,
          data: {
            path:
              this.pathArg(args) ?? this.pathFromText(resultText) ?? "unknown",
            content: this.stripTimingHeaders(resultText) || undefined,
            ...this.viewFileLineRange(resultText),
            success,
            error,
            status: success
              ? OPERATION_STATUS.COMPLETED
              : OPERATION_STATUS.FAILED,
          } as FileReadData,
        },
      ];
    }

    if (
      result.type === ANTIGRAVITY_ENTRY_TYPES.CODE_ACTION ||
      ANTIGRAVITY_FILE_WRITE_TOOL_NAMES.has(normalizedName)
    ) {
      return this.buildCodeAction(
        call,
        result,
        timestamp,
        success,
        error,
        mapping.fileEditPatch
      );
    }

    if (
      result.type === ANTIGRAVITY_ENTRY_TYPES.MCP_TOOL ||
      result.type === ANTIGRAVITY_ENTRY_TYPES.LIST_RESOURCES ||
      result.type === ANTIGRAVITY_ENTRY_TYPES.READ_RESOURCE ||
      normalizedName === ANTIGRAVITY_TOOL_NAMES.CALL_MCP_TOOL ||
      normalizedName === ANTIGRAVITY_TOOL_NAMES.LIST_RESOURCES ||
      normalizedName === ANTIGRAVITY_TOOL_NAMES.READ_RESOURCE
    ) {
      const target = this.mcpTarget(call, result);
      return [
        {
          type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
          timestamp,
          data: {
            server: target.server,
            tool: target.tool,
            toolCallId: mapping.toolCallId,
            parameters: this.mcpParameters(args),
            result: {
              success,
              output: resultText || undefined,
              error,
            },
          } as McpToolCallData,
        },
      ];
    }

    if (
      result.type === ANTIGRAVITY_ENTRY_TYPES.SEARCH_WEB ||
      normalizedName === ANTIGRAVITY_TOOL_NAMES.SEARCH_WEB
    ) {
      const query =
        this.stringArg(args, ["SearchQuery", "query", "Query"]) ?? "";
      return [
        {
          type: CLI_EVENT_TYPES.WEB_SEARCH,
          timestamp,
          data: {
            query,
            results: this.parseWebSources(resultText),
            output: this.webSummary(resultText),
            success,
            error,
            toolCallId: mapping.toolCallId,
          } as WebSearchData,
        },
      ];
    }

    if (result.type === ANTIGRAVITY_WIRE_VALUES.SYSTEM_MESSAGE) {
      return [
        {
          type: CLI_EVENT_TYPES.TOOL_CALL,
          timestamp,
          data: {
            name: "background_task",
            parameters: taskId ? { taskId } : {},
            id,
            result: {
              success,
              output: resultText || undefined,
              error,
            },
          } as ToolCall,
        },
      ];
    }

    return [
      {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        timestamp,
        data: {
          name: toolName,
          parameters: args,
          id,
          result: {
            success,
            output: resultText || undefined,
            error,
          },
        } as ToolCall,
      },
    ];
  }

  private static parseSubagents(
    args: Record<string, unknown>,
    resultText: string
  ): { agentId: string; label?: string }[] {
    const ids = parseAntigravityJsonObjectSequence(resultText).flatMap(
      (item) =>
        typeof item.conversationId === "string" ? [item.conversationId] : []
    );
    return readAntigravitySubagentDescriptors(args).flatMap((child, index) => {
      const conversationId = ids[index];
      return typeof conversationId === "string"
        ? [
            {
              agentId: conversationId,
              label: typeof child.Role === "string" ? child.Role : undefined,
            },
          ]
        : [];
    });
  }

  static buildUnmatchedCall(
    call: AntigravityPlannerToolCall,
    timestamp: number,
    eventId?: string
  ): CliEvent {
    return {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      timestamp,
      data: {
        name: call.name,
        parameters: call.args ?? {},
        id: eventId,
      } as ToolCall,
    };
  }

  static buildAskUserQuestionInitiatedEvent(
    call: AntigravityPlannerToolCall,
    toolCallId: string,
    timestamp: number
  ): CliEvent {
    return {
      type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
      timestamp,
      data: {
        toolCallId,
        questions: this.parseQuestions(call.args),
        status: OPERATION_STATUS.INITIATED,
      } as AskUserQuestionData,
    };
  }

  private static buildAskUserQuestionCompletedEvent(
    call: AntigravityPlannerToolCall | undefined,
    result: AntigravityTranscriptEntry,
    toolCallId: string | undefined,
    timestamp: number
  ): CliEvent {
    const questions = this.parseQuestions(call?.args);
    const answers = this.parseAnswers(this.stringContent(result));
    const resolvedQuestions = questions.map((question, index) => ({
      ...question,
      ...this.resolveAnswer(
        answers.get(index + 1) ??
          (questions.length === 1 ? this.stringContent(result) : undefined),
        question.options
      ),
    }));
    const completed = result.status === ANTIGRAVITY_WIRE_VALUES.DONE;

    return {
      type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
      timestamp,
      data: {
        toolCallId,
        questions: resolvedQuestions,
        status: completed
          ? OPERATION_STATUS.COMPLETED
          : OPERATION_STATUS.FAILED,
        declined: completed
          ? undefined
          : {
              reason: "rejected",
              feedback: this.stringContent(result) || undefined,
            },
      } as AskUserQuestionData,
    };
  }

  private static parseQuestions(
    args: Record<string, unknown> | undefined
  ): AskUserQuestionEntry[] {
    let rawQuestions = args?.questions;
    if (typeof rawQuestions === "string") {
      try {
        rawQuestions = JSON.parse(rawQuestions);
      } catch {
        return [];
      }
    }
    if (!Array.isArray(rawQuestions)) {
      return [];
    }

    return rawQuestions.map((rawQuestion) => {
      const question = isRecord(rawQuestion) ? rawQuestion : {};
      return {
        question:
          typeof question.question === "string" ? question.question : "",
        multiSelect:
          typeof question.is_multi_select === "boolean"
            ? question.is_multi_select
            : typeof question.multiSelect === "boolean"
              ? question.multiSelect
              : undefined,
        options: this.parseOptions(question.options),
      };
    });
  }

  private static parseOptions(rawOptions: unknown): AskUserQuestionOption[] {
    if (!Array.isArray(rawOptions)) {
      return [];
    }

    return rawOptions.map((rawOption) => {
      if (isRecord(rawOption)) {
        return parseAskUserQuestionOptionRecord(rawOption);
      }

      if (typeof rawOption !== "string") {
        return { label: "" };
      }

      const normalized = rawOption
        .replace(/^\s*\(Recommended\)\s*/i, "")
        .trim();
      const separator = normalized.match(/\s+-\s+/);
      if (!separator || separator.index === undefined) {
        return { label: normalized };
      }

      const label = normalized.slice(0, separator.index).trim();
      const detail = normalized.slice(separator.index + separator[0].length);
      const previewMarker = detail.search(/ASCII Art\s*:/i);
      if (previewMarker < 0) {
        return { label, description: detail.trim() };
      }

      const description = detail.slice(0, previewMarker).trim();
      const preview = detail
        .slice(previewMarker + "ASCII Art:".length)
        .replace(/^\r?\n/, "")
        .replace(/\s+$/, "");
      return {
        label,
        description: description || undefined,
        preview: preview || undefined,
      };
    });
  }

  private static parseAnswers(content: string): Map<number, string> {
    const answers = new Map<number, string>();
    let currentAnswer: number | undefined;
    let lines: string[] = [];

    const flush = () => {
      if (currentAnswer !== undefined) {
        answers.set(currentAnswer, lines.join("\n").trim());
      }
    };

    for (const line of content.split(/\r?\n/)) {
      const match = line.match(/^\s*A(\d+)\s*:\s*(.*)$/i);
      if (match) {
        flush();
        currentAnswer = Number(match[1]);
        lines = [match[2]];
      } else if (currentAnswer !== undefined) {
        lines.push(line);
      }
    }
    flush();
    return answers;
  }

  private static resolveAnswer(
    answer: string | undefined,
    options: AskUserQuestionOption[]
  ): { answer?: string; answerPreview?: string } {
    if (!answer) {
      return {};
    }

    const normalizedAnswer = answer
      .replace(/^\s*\(Recommended\)\s*/i, "")
      .trim();
    const selected = options.find(
      (option) =>
        normalizedAnswer === option.label ||
        normalizedAnswer.startsWith(`${option.label} - `) ||
        normalizedAnswer.startsWith(`${option.label}\n`)
    );
    return selected
      ? { answer: selected.label, answerPreview: selected.preview }
      : { answer: normalizedAnswer };
  }

  private static buildCodeAction(
    call: AntigravityPlannerToolCall | undefined,
    result: AntigravityTranscriptEntry,
    timestamp: number,
    success: boolean,
    error: string | undefined,
    fileEditPatch: UnifiedDiffHunk[] | undefined
  ): CliEvent[] {
    const args = call?.args ?? {};
    const toolName = call?.name.toLowerCase() ?? "";
    const resultText = this.stringContent(result);
    const path =
      this.pathArg(args) ?? this.pathFromText(resultText) ?? "unknown";
    const content =
      this.stringArg(args, [
        "CodeContent",
        "Content",
        "content",
        "file_text",
      ]) ?? "";
    const status = success
      ? OPERATION_STATUS.COMPLETED
      : OPERATION_STATUS.FAILED;

    // agy 1.5 `write_file` with `Append: true` adds `Content` to the end of
    // the file, yet still reports "Created file.": show the added text as an
    // edit rather than as a write that replaced the file. The step-database
    // patch places it at its real line numbers.
    if (this.isAppend(args)) {
      return [
        {
          type: CLI_EVENT_TYPES.FILE_EDIT,
          timestamp,
          data: {
            path,
            structuredPatch: fileEditPatch,
            oldContent: "",
            newContent: content,
            status,
            success,
            error,
          } as FileEditData,
        },
      ];
    }

    const isCreate =
      ANTIGRAVITY_FILE_CREATE_TOOL_NAMES.has(toolName) ||
      /created file/i.test(resultText);

    if (isCreate) {
      return [
        {
          type: CLI_EVENT_TYPES.FILE_WRITE,
          timestamp,
          data: {
            path,
            content,
            status,
            success,
            error,
          } as FileWriteData,
        },
      ];
    }

    // agy 1.5 `edit_file` reports only "Made N replacement(s) in <path>
    // starting at line L (+a/-b lines)." with no diff block. Its real diff
    // comes from the step database; Target/Replacement remain the fallback.
    const structuredPatch =
      fileEditPatch ??
      CliParseUtils.parseUnifiedDiff(this.diffBlock(resultText) ?? resultText);
    const replacements = this.replacementCount(resultText);
    return [
      {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        timestamp,
        data: {
          path,
          structuredPatch,
          // `edit_file` replaces every occurrence of Target.
          replaceAll: replacements === undefined ? undefined : replacements > 1,
          oldContent: this.stringArg(args, [
            "TargetContent",
            "Target",
            "oldContent",
          ]),
          // An empty Replacement deletes the target, so keep "" here.
          newContent: this.stringArg(
            args,
            ["ReplacementContent", "Replacement", "newContent"],
            { allowEmpty: true }
          ),
          status,
          success,
          error,
        } as FileEditData,
      },
    ];
  }

  private static resultSucceeded(
    toolName: string,
    entry: AntigravityTranscriptEntry
  ): boolean {
    if (
      entry.status === ANTIGRAVITY_WIRE_VALUES.ERROR ||
      (typeof entry.error === "string" && entry.error.trim())
    ) {
      return false;
    }
    const explicit = entry.success;
    if (typeof explicit === "boolean") {
      return explicit;
    }
    const exitCode = this.exitCode(toolName, entry);
    if (exitCode !== undefined) {
      return exitCode === 0;
    }
    if (
      entry.source === ANTIGRAVITY_WIRE_VALUES.SYSTEM &&
      entry.type === ANTIGRAVITY_WIRE_VALUES.SYSTEM_MESSAGE
    ) {
      return !/\b(error|failed|failure|cancelled|canceled)\b/i.test(
        this.stringContent(entry)
      );
    }
    if (
      /^\s*(error|failed|failure|cancelled|canceled)\b/i.test(
        this.stringContent(entry)
      )
    ) {
      return false;
    }
    return (
      entry.source !== ANTIGRAVITY_WIRE_VALUES.SYSTEM ||
      entry.type === ANTIGRAVITY_WIRE_VALUES.SYSTEM_MESSAGE
    );
  }

  private static resultError(
    entry: AntigravityTranscriptEntry
  ): string | undefined {
    const error = entry.error;
    if (typeof error === "string" && error.trim()) {
      return error.trim();
    }
    const content = this.stringContent(entry);
    return content &&
      /\b(error|failed|failure|cancelled|canceled)\b/i.test(content)
      ? content
      : undefined;
  }

  private static exitCode(
    toolName: string,
    entry: AntigravityTranscriptEntry
  ): number | undefined {
    const value = entry.exit_code ?? entry.exitCode;
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    const isRunCommand =
      toolName.toLowerCase() === ANTIGRAVITY_TOOL_NAMES.RUN_COMMAND ||
      entry.type === ANTIGRAVITY_ENTRY_TYPES.RUN_COMMAND;
    const isBackgroundCompletion =
      entry.source === ANTIGRAVITY_WIRE_VALUES.SYSTEM &&
      entry.type === ANTIGRAVITY_WIRE_VALUES.SYSTEM_MESSAGE;
    if (!isRunCommand && !isBackgroundCompletion) {
      return undefined;
    }
    const content = this.stringContent(entry);
    // agy puts "Exit code: N" on the first line of a run_command result; a
    // later line is command output and may say anything.
    const match = isRunCommand
      ? content.split(/\r?\n/, 1)[0]!.match(/^Exit code:\s*(-?\d+)\s*$/i)
      : content.match(/\bexited with code\s+(-?\d+)\b/i);
    if (!match) {
      return undefined;
    }
    const raw = match[1];
    return raw !== undefined ? Number(raw) : undefined;
  }

  private static stringContent(entry: AntigravityTranscriptEntry): string {
    return typeof entry.content === "string" ? entry.content.trim() : "";
  }

  private static stringArg(
    args: Record<string, unknown>,
    keys: string[],
    options: { allowEmpty?: boolean } = {}
  ): string | undefined {
    for (const key of keys) {
      const value = args[key];
      if (typeof value === "string" && (options.allowEmpty || value.trim())) {
        return value;
      }
    }
    return undefined;
  }

  /**
   * agy prefixes every tool result with "Created At:" / "Completed At:" lines
   * (often twice); they are timing metadata, not the tool's output.
   */
  private static stripTimingHeaders(text: string): string {
    return text.replace(/^(?:(?:Created|Completed) At:[^\n]*\r?\n)+/, "");
  }

  private static pathArg(args: Record<string, unknown>): string | undefined {
    const value = this.stringArg(args, [
      "AbsolutePath",
      "TargetFile",
      "Path",
      "FilePath",
      "file_path",
      "path",
    ]);
    return value ? this.normalizePath(value) : undefined;
  }

  private static pathFromText(text: string): string | undefined {
    const match = text.match(
      /(?:file(?:\s+path)?|to)\s*[:=]?\s*(file:\/\/\/[^\s]+|[A-Za-z]:[\\/][^\r\n]+)$/im
    );
    return match?.[1]
      ? this.normalizePath(match[1].replace(/[.,]+$/, ""))
      : undefined;
  }

  private static normalizePath(value: string): string {
    let normalized = value.trim();
    if (normalized.startsWith("file://")) {
      normalized = normalized.replace(/^file:\/\//i, "");
      if (normalized.startsWith("/")) {
        normalized = normalized.slice(1);
      }
      try {
        normalized = decodeURIComponent(normalized);
      } catch {
        // Keep the provider's path when the URI is not valid percent-encoding.
      }
    }
    return normalized;
  }

  /**
   * agy's read result never echoes the requested StartLine/EndLine
   * directly — the only record of what was actually returned is the rendered
   * summary line: "Showing lines X-Y of N" from `read_file` (agy 1.5), or
   * "Showing lines X to Y" plus a separate "Total Lines: N" from the older
   * `view_file`. A whole-file read reports the same range as [1, totalLines],
   * which should not surface as a segment read.
   */
  private static viewFileLineRange(text: string): {
    lineStart?: number;
    lineEnd?: number;
  } {
    const showing = text.match(
      /Showing lines\s+(\d+)\s*(?:to|-)\s*(\d+)(?:\s+of\s+(\d+))?/i
    );
    if (!showing) {
      return {};
    }
    const lineStart = Number(showing[1]);
    const lineEnd = Number(showing[2]);
    const total = showing[3] ?? text.match(/Total Lines:\s*(\d+)/i)?.[1];
    const totalLines = total ? Number(total) : undefined;
    const isSegmentRead =
      lineStart > 1 || (totalLines !== undefined && lineEnd < totalLines);
    return isSegmentRead ? { lineStart, lineEnd } : {};
  }

  /** agy 1.5 `write_file` appends `Content` instead of replacing the file. */
  private static isAppend(args: Record<string, unknown>): boolean {
    return args.Append === true;
  }

  /** N from agy 1.5 `edit_file`'s "Made N replacement(s) in …" result. */
  private static replacementCount(text: string): number | undefined {
    const match = text.match(/\bMade (\d+) replacements? in\b/);
    return match ? Number(match[1]) : undefined;
  }

  private static diffBlock(text: string): string | undefined {
    const match = text.match(
      /\[diff_block_start\]\s*([\s\S]*?)\s*\[diff_block_end\]/i
    );
    return match?.[1];
  }

  private static parseCommandOutput(text: string): {
    output?: string;
    stderr?: string;
  } {
    const stdoutMatch = text.match(
      /(?:^|\n)\s*(?:stdout|standard output)\s*:\s*([\s\S]*?)(?=\n\s*(?:stderr|standard error|exit\s*code|completed at)\s*:|$)/i
    );
    const stderrMatch = text.match(
      /(?:^|\n)\s*(?:stderr|standard error)\s*:\s*([\s\S]*?)(?=\n\s*(?:stdout|standard output|exit\s*code|completed at)\s*:|$)/i
    );
    return {
      output:
        stdoutMatch?.[1]?.trim() ||
        (!stderrMatch ? text || undefined : undefined),
      stderr: stderrMatch?.[1]?.trim() || undefined,
    };
  }

  private static mcpTarget(
    call: AntigravityPlannerToolCall | undefined,
    result: AntigravityTranscriptEntry
  ): { server: string; tool: string } {
    const args = call?.args ?? {};
    const target = this.stringArg(args, ["Target", "target", "tool"]);
    const serverName = this.stringArg(args, ["ServerName"]);
    const toolName = this.stringArg(args, ["ToolName"]);
    if (serverName && toolName) {
      return { server: serverName, tool: toolName };
    }
    // `list_resources` / `read_resource` name only the server: the call itself
    // is the operation, so it must not be read as a tool on an unknown server.
    if (serverName && !target) {
      return {
        server: serverName,
        tool: call?.name || result.type.toLowerCase(),
      };
    }
    if (target) {
      const match = target.match(/^([^/().]+)[/.]([^/().]+)$/);
      if (match) {
        return { server: match[1], tool: match[2] };
      }
      return { server: "unknown", tool: target };
    }
    return {
      server: typeof result.server === "string" ? result.server : "unknown",
      tool:
        (typeof result.tool === "string" && result.tool) ||
        call?.name ||
        result.type.toLowerCase(),
    };
  }

  private static mcpParameters(
    args: Record<string, unknown>
  ): Record<string, unknown> | undefined {
    const parameters = args.Arguments ?? args.arguments;
    return isRecord(parameters)
      ? parameters
      : Object.keys(args).length > 0
        ? args
        : undefined;
  }

  private static parseWebSources(
    text: string
  ): Array<{ title: string; url: string; snippet?: string }> | undefined {
    const sources: Array<{ title: string; url: string; snippet?: string }> = [];
    for (const line of text.split(/\r?\n/)) {
      const linked = line.match(
        /^\s*(?:\d+[.)]|\[\d+\])\s+\[([^\]]+)\]\((https?:\/\/[^)]+)\)/
      );
      if (linked) {
        sources.push({ title: linked[1], url: linked[2] });
        continue;
      }
      const plain = line.match(/^\s*(?:\d+[.)]|\[\d+\])\s+(https?:\/\/\S+)/);
      if (plain) {
        const url = plain[1].replace(/[),.;]+$/, "");
        sources.push({ title: url, url });
      }
    }
    return sources.length > 0 ? sources : undefined;
  }

  /**
   * The answer before its `Sources:` list, without the `Created At:` /
   * `Completed At:` lines Antigravity puts first (the row already has the
   * search's timing).
   */
  private static webSummary(text: string): string | undefined {
    const summary = this.stripTimingHeaders(text)
      .split(/\r?\n\s*Sources\s*:/i)[0]
      ?.trim();
    return summary || undefined;
  }

  private static toolNameFromResult(entry: AntigravityTranscriptEntry): string {
    if (typeof entry.tool === "string" && entry.tool) {
      return entry.tool;
    }
    if (isRecord(entry.result) && typeof entry.result.tool === "string") {
      return entry.result.tool;
    }
    return entry.type.toLowerCase();
  }
}

/**
 * The subagents an `invoke_subagent` call asked for, in submission order (the
 * order its result lists the created conversations). agy 1.4.12 and later
 * spawn one subagent per call with flat `Prompt`/`Role`/`TypeName`/`Model`
 * arguments; earlier releases pass a JSON array string in `Subagents`.
 */
export function readAntigravitySubagentDescriptors(
  args: Record<string, unknown>
): Record<string, unknown>[] {
  if (typeof args.Subagents === "string") {
    try {
      const parsed: unknown = JSON.parse(args.Subagents);
      return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
    } catch {
      return [];
    }
  }
  return typeof args.Prompt === "string" ? [args] : [];
}

/** The creation result contains adjacent JSON objects among explanatory text. */
export function parseAntigravityJsonObjectSequence(
  text: string
): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = [];
  let depth = 0;
  let start = -1;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === "{") {
      if (depth++ === 0) start = index;
    } else if (character === "}" && depth > 0 && --depth === 0 && start >= 0) {
      try {
        const parsed: unknown = JSON.parse(text.slice(start, index + 1));
        if (isRecord(parsed)) results.push(parsed);
      } catch {
        // Ignore surrounding non-JSON braces in the human-readable result.
      }
      start = -1;
    }
  }
  return results;
}
