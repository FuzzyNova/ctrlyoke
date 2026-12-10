import chalk from "chalk";
import { COMMAND_DISPLAY_SHELL_LABELS } from "../types/CommandDisplayFormatter";
import type { CliEvent } from "../types/CliOutputTypes";
import type {
  TextData,
  ThinkingBlock,
  BashCommandData,
  FileReadData,
  FileWriteData,
  FileEditData,
  FileDeleteData,
  McpToolCallData,
  WebSearchData,
  ToolCall,
  ToolResultData,
  AskUserQuestionData,
  AskUserQuestionDeclined,
  CompactionData,
  FollowUpResumedData,
  BackgroundWorkHoldData,
  BackgroundWorkAbandonedData,
  UserSteerData,
} from "../types/CliOutputTypes";
import {
  getBackgroundTaskLabel,
  getBackgroundWorkHoldHeadline,
  getBackgroundWorkAbandonedNotice,
} from "../utils/BackgroundWorkHoldText";
import { queueTargetKey } from "../utils/OutputTargetKeys";
import { RUN_END_REASON_LABELS } from "../utils/RunEndReasonDerivation";
import { worktreeSwitchNotice } from "../utils/WorktreeSwitchNotice";
import {
  CLI_EVENT_TYPES,
  RUN_END_REASON_KINDS,
  OPERATION_STATUS,
  SUBAGENT_SPAWN_STATES,
  PREVIEW_PROMPT_CATEGORY_LABELS,
  PREVIEW_MUTATION_SCOPES,
  PREVIEW_TRUNCATION_REASON_COPY,
  PREVIEW_TRUNCATION_REASONS,
  SCRIPT_OUTPUT_SOURCES,
  SCRIPT_SOURCE_LABELS,
  SCRIPT_VERDICT_OUTCOMES,
  STATUS_MESSAGE_SEVERITY,
  USER_STEER_ATTRIBUTIONS,
  DIFF_LINE_TYPES,
  formatSubWorkflowRunsLabel,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  type HarnessId,
} from "../types/DashboardConstants";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../types/SubWorkflowTypes";
import {
  generateDiffLines,
  getStructuredPatchDiffLines,
  normalizeStructuredPatch,
  type DiffLine,
} from "../utils/DiffLines";
import {
  type RunEndReason,
  type RunWarning,
  type WorkflowPauseReason,
  type WorkflowStopReason,
  type ScriptVerdict,
} from "../types/CtrlYokeTypes";
import type { ScriptRuntimeOutput } from "../types/CtrlYokeTypes";
import type { CliOutput, TokenStats } from "../types/WebviewMessageTypes";
import { formatVerdictSummary } from "../core/orchestration/ScriptExecutionReporter";
import { formatComparison } from "../utils/ScriptComparison";
import { resolveVerdictDisplay } from "../utils/ScriptComparison";
import type {
  PromptAttemptStats,
  PromptStartData,
} from "../core/WorkflowInstance";
import type {
  ParallelGroupDefinition,
  WorkflowTokenTotals,
  WorktreeRunProjection,
} from "../types/CtrlYokeTypes";
import type {
  StepExecutionPreview,
  WorkflowExecutionPreview,
} from "../types/ExecutionPreviewTypes";
import { formatLimitValue } from "../utils/LimitUtils";
import {
  formatTokenBreakdown,
  formatCostLabel,
  formatCostSourcePhrase,
  formatTokenCount,
  formatTokenTotal,
  resolveTokenTotal,
  TOKEN_USAGE_SCOPE_NOTE,
  TOKEN_TOTAL_CACHE_NETTED_NOTE,
  isCacheInputSubset,
} from "../utils/TokenFormatting";
import { secretRedactionService } from "../utils/SecretRedactionService";
import {
  formatFinalPassLabel,
  formatParallelStepsLabel,
  formatStepTargetLabel,
} from "../utils/FinalStepLabels";
import { formatThinkingLabel } from "../utils/ThinkingBlockFormat";
import { getToolResultText } from "../utils/toolResultText";
import { formatMcpToolLabel } from "../utils/formatMcpToolLabel";
import { getScriptOutputText } from "../utils/StepOutputText";
import { resolveCtrlYokeToolModel } from "../utils/ctrlyokeToolViews/registry";
import { COORDINATION_UNTRUSTED_LABEL } from "../utils/ctrlyokeToolViews/coordinationPresentation";
import {
  TOOL_TERMINAL_TONES,
  type ToolTerminalLine,
} from "../utils/ctrlyokeToolViews/shared";
import { getFileReadHeaderText } from "../utils/FileReadHeaderText";
import { getCliCommandDisplayParts } from "../utils/outputCommandDisplay";
import {
  formatWorktreeOutcome,
  WORKTREE_OUTCOME_SEVERITIES,
} from "../utils/formatWorktreeOutcome";
import { MCP_SUBMIT_COMMIT_MESSAGE_TOOL_NAME } from "../utils/McpToolDefinitions";
import { CliEventStream } from "./CliEventStream";

/** Maximum diff lines shown before truncating with a "… N more" message. */
const MAX_DIFF_LINES = 60;
/** Maximum prompt lines shown in the terminal's bounded preview. */
const MAX_PREVIEW_LINES = 20;
const MAX_EVENT_DETAIL_LINES = 8;
const MAX_EVENT_DETAIL_LINE_LENGTH = 200;
const MAX_SCRIPT_OUTPUT_LINES = 200;
const MAX_SCRIPT_OUTPUT_CHARS = 20_000;
const MAX_SCRIPT_VERDICT_FIELD_LINES = 20;
const MAX_SCRIPT_VERDICT_FIELD_CHARS = 4_000;
const EVENTS_LOG_PATH_HINT = ".ctrlyoke/.runs/…/events.jsonl";
const SCRIPT_OUTPUT_BORDER = "#c878ff";
const ASK_USER_QUESTION_DECLINE_LABELS = {
  clarify: "Asked to clarify",
  rejected: "Question declined",
} as const satisfies Record<AskUserQuestionDeclined["reason"], string>;

interface ScriptStreamingState {
  shownChars: number;
  shownLines: number;
  totalChars: number;
  totalLines: number;
  endsWithNewline: boolean;
}

function countOutputLines(text: string): number {
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

function boundBashOutput(text: string): string {
  if (!text) return text;
  let bounded = text;
  let omittedChars = 0;
  let omittedLines = 0;

  if (bounded.length > MAX_SCRIPT_OUTPUT_CHARS) {
    omittedChars = bounded.length - MAX_SCRIPT_OUTPUT_CHARS;
    bounded = bounded.slice(0, MAX_SCRIPT_OUTPUT_CHARS);
  }

  if (countOutputLines(bounded) > MAX_SCRIPT_OUTPUT_LINES) {
    const lines = bounded.split("\n");
    omittedLines = countOutputLines(bounded) - MAX_SCRIPT_OUTPUT_LINES;
    bounded = lines.slice(0, MAX_SCRIPT_OUTPUT_LINES).join("\n");
  }

  if (omittedChars || omittedLines) {
    const detail = formatOmittedDetail(omittedLines, omittedChars);
    bounded += `${bounded.endsWith("\n") ? "" : "\n"}${formatTruncationNotice(detail)}`;
  }
  return bounded;
}

export function hasFileEditDiff(data: FileEditData): boolean {
  return (
    (data.structuredPatch !== undefined && data.structuredPatch.length > 0) ||
    data.oldContent !== undefined ||
    data.newContent !== undefined
  );
}

function countNewOutputLines(text: string, endsWithNewline: boolean): number {
  if (!text) return 0;
  const newlineCount = (text.match(/\n/g) ?? []).length;
  const trailingLine = text.endsWith("\n") ? 0 : 1;
  const alreadyOpenLine = endsWithNewline ? 0 : 1;
  return newlineCount + trailingLine - alreadyOpenLine;
}

function formatTruncationNotice(detail: string): string {
  return `… ${detail} (see ${EVENTS_LOG_PATH_HINT})`;
}

function formatOmittedDetail(
  omittedLines: number,
  omittedChars: number
): string {
  return [
    omittedLines > 0 ? `${omittedLines} more lines` : "",
    omittedChars > 0 ? `${omittedChars} more characters` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

function truncateEventText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)} ${formatTruncationNotice(
    `${text.length - maxChars} more characters`
  )}`;
}

function scriptOutputLabel(output: CliOutput): string | undefined {
  return output.source === undefined
    ? undefined
    : SCRIPT_SOURCE_LABELS[output.source];
}

function scriptHeaderLabel(output: CliOutput): string | undefined {
  const label = scriptOutputLabel(output);
  if (!label) return undefined;
  return output.source === SCRIPT_OUTPUT_SOURCES.END_CONDITION &&
    (output.attemptIndex ?? 0) > 0
    ? `${label} retry ${(output.attemptIndex ?? 0) + 1}`
    : label;
}

function scriptCompareLabel(verdict: ScriptVerdict): string {
  return formatComparison(verdict);
}

function scriptOutcomePresentation(outcome: ScriptVerdict["outcome"]): {
  icon: string;
  label: string;
  color: (text: string) => string;
} {
  if (outcome === SCRIPT_VERDICT_OUTCOMES.PASSED) {
    return { icon: "✔", label: "Passed", color: chalk.green };
  }
  if (outcome === SCRIPT_VERDICT_OUTCOMES.FAILED) {
    return { icon: "✖", label: "Failed", color: chalk.red };
  }
  return { icon: "⚠", label: "Errored", color: chalk.yellow };
}

/**
 * The one rule for labelling a sub-workflow child's progress: its label
 * (`[name] `) goes in front of the step name or caption. The root run has no
 * prefix, so its lines are returned unchanged.
 */
export function applyCliLinePrefix(
  prefix: string | undefined,
  text: string
): string {
  return prefix ? `[${prefix}] ${text}` : text;
}

export interface CliOutputTarget {
  stepIndex: number;
  stepName: string;
  key?: string;
  /** Live CLI-only nesting prefix for attributed subagent events. */
  subagentPrefix?: string;
}

/** Prompt-header details resolved by the CLI from the active workflow runtime. */
export interface CliPromptHeaderData extends PromptStartData {
  harness?: HarnessId;
  model?: string;
  /**
   * Copyable `history show --step` value appended to the step label. Only
   * history replay sets it; live `ctrlyoke run` output never does.
   */
  stepSelector?: string;
  includeStepPosition?: boolean;
}

// ---- Diff renderer ----

function renderDiffBlock(data: FileEditData): void {
  let lines: DiffLine[];
  if (data.structuredPatch && data.structuredPatch.length > 0) {
    lines = getStructuredPatchDiffLines(
      normalizeStructuredPatch(data.structuredPatch)
    );
  } else if (data.oldContent !== undefined && data.newContent !== undefined) {
    lines = generateDiffLines(data.oldContent, data.newContent);
  } else {
    return;
  }

  if (lines.length === 0) return;

  const displayLines = lines.slice(0, MAX_DIFF_LINES);
  const remaining = lines.length - displayLines.length;

  const maxNum = Math.max(
    ...lines.map((l) => Math.max(l.oldLineNum ?? 0, l.newLineNum ?? 0))
  );
  const numWidth = Math.max(3, String(maxNum).length);

  for (const line of displayLines) {
    const oldN =
      line.oldLineNum !== undefined
        ? String(line.oldLineNum).padStart(numWidth)
        : " ".repeat(numWidth);
    const newN =
      line.newLineNum !== undefined
        ? String(line.newLineNum).padStart(numWidth)
        : " ".repeat(numWidth);
    const nums = chalk.dim(`${oldN} ${newN}`);

    switch (line.type) {
      case DIFF_LINE_TYPES.ADDED:
        console.log(chalk.green(`  ${nums} + ${line.content}`));
        break;
      case DIFF_LINE_TYPES.REMOVED:
        console.log(chalk.red(`  ${nums} - ${line.content}`));
        break;
      case DIFF_LINE_TYPES.CONTEXT:
        console.log(chalk.dim(`  ${nums}   ${line.content}`));
        break;
    }
  }

  if (remaining > 0) {
    console.log(
      chalk.dim(
        `  ${formatTruncationNotice(`${remaining} more line${remaining !== 1 ? "s" : ""}`)}`
      )
    );
  }
}

function writeEventLine(
  content: string,
  border: (text: string) => string = chalk.cyan
): void {
  console.log(`${border("│")} ${content}`);
}

/** Write bounded secondary event detail with an explicit truncation notice. */
function writeBoundedEventDetail(
  text: string,
  maxLines: number,
  indentation: string,
  border: (text: string) => string = chalk.cyan,
  textColor: (text: string) => string = chalk.dim
): void {
  const lines = text.split(/\r?\n/);
  const displayedLines = lines.slice(0, maxLines);

  for (const line of displayedLines) {
    if (line.length > MAX_EVENT_DETAIL_LINE_LENGTH) {
      writeEventLine(
        textColor(
          `${indentation}${line.slice(0, MAX_EVENT_DETAIL_LINE_LENGTH)}…`
        ),
        border
      );
      writeEventLine(
        chalk.dim(
          `${indentation}${formatTruncationNotice(`${line.length - MAX_EVENT_DETAIL_LINE_LENGTH} more characters`)}`
        ),
        border
      );
    } else {
      writeEventLine(textColor(`${indentation}${line}`), border);
    }
  }

  const remaining = lines.length - displayedLines.length;
  if (remaining > 0) {
    writeEventLine(
      chalk.dim(
        `${indentation}${formatTruncationNotice(`${remaining} more line${remaining !== 1 ? "s" : ""}`)}`
      ),
      border
    );
  }
}

function terminalToneColor(
  tone: ToolTerminalLine["tone"]
): (text: string) => string {
  switch (tone) {
    case TOOL_TERMINAL_TONES.warning:
      return chalk.yellow;
    case TOOL_TERMINAL_TONES.untrusted:
    case TOOL_TERMINAL_TONES.muted:
    default:
      return chalk.dim;
  }
}

function renderMcpToolBody(
  data: McpToolCallData,
  includeHeader: boolean
): void {
  if (includeHeader) {
    const params = data.parameters
      ? truncateEventText(JSON.stringify(data.parameters), 80)
      : "";
    console.log(
      chalk.magenta(formatMcpToolLabel(data.server, data.tool)) +
        (params ? " " + chalk.dim(params) : "")
    );
  }
  if (!data.result) return;

  const resolved = resolveCtrlYokeToolModel(data);
  if (!resolved) {
    const text = getToolResultText(data.result);
    const color = data.result.success ? chalk.dim : chalk.red;
    writeBoundedEventDetail(
      text,
      MAX_EVENT_DETAIL_LINES,
      "  ⎿  ",
      color,
      color
    );
    console.log();
    return;
  }

  writeEventLine(
    chalk[resolved.warning ? "yellow" : "dim"](`  ⎿  ${resolved.summary}`),
    resolved.warning ? chalk.yellow : chalk.cyan
  );
  const maxLines =
    data.tool === MCP_SUBMIT_COMMIT_MESSAGE_TOOL_NAME
      ? MAX_PREVIEW_LINES
      : MAX_EVENT_DETAIL_LINES;
  const lines = resolved.terminalLines.flatMap((line) =>
    line.text.split(/\r?\n/u).map((text) => ({ ...line, text }))
  );
  if (lines.some((line) => line.tone === TOOL_TERMINAL_TONES.untrusted)) {
    writeEventLine(chalk.dim(`  ${COORDINATION_UNTRUSTED_LABEL}`));
  }
  for (const line of lines.slice(0, maxLines)) {
    const color = terminalToneColor(line.tone);
    const truncated = line.text.length > MAX_EVENT_DETAIL_LINE_LENGTH;
    const text = truncated
      ? `${line.text.slice(0, MAX_EVENT_DETAIL_LINE_LENGTH)}…`
      : line.text;
    writeEventLine(color(`     ${text}`), color);
    if (truncated) {
      writeEventLine(
        chalk.dim(
          `     ${formatTruncationNotice(`${line.text.length - MAX_EVENT_DETAIL_LINE_LENGTH} more characters`)}`
        )
      );
    }
  }
  const remaining = lines.length - maxLines;
  if (remaining > 0) {
    writeEventLine(
      chalk.dim(`     ${formatTruncationNotice(`${remaining} more lines`)}`)
    );
  }
  console.log();
}

function formatAskUserQuestionCount(count: number): string {
  return `${count} question${count === 1 ? "" : "s"}`;
}

function formatAskUserQuestionDecline(
  declined: AskUserQuestionDeclined
): string {
  return ASK_USER_QUESTION_DECLINE_LABELS[declined.reason];
}

// ---- Main formatter ----

/**
 * Chalk-based terminal renderer for CliEvent arrays.
 * Used by the standalone ctrlyoke CLI to stream structured output to stdout.
 */
export class CliTerminalFormatter {
  /**
   * Applies a command's `--no-color` decision to every chalk call in the
   * bundle.
   *
   * This must mutate `chalk.level` rather than write `process.env.NO_COLOR`:
   * chalk 5 resolves its level once while the module initializes, which in the
   * esbuild bundle happens before any command action runs, so an env write at
   * action time is silently ignored. A `NO_COLOR` the user exported before
   * launching ctrlyoke is unaffected — that one is read in time.
   *
   * Passing `true` is deliberately a no-op rather than a force-on: it must not
   * override chalk's own TTY/pipe detection, which is what keeps redirected
   * output clean without the flag.
   */
  static setColorEnabled(enabled: boolean): void {
    if (!enabled) {
      chalk.level = 0;
    }
  }

  /** Renders the live start marker for one workflow parallel group. */
  static renderParallelGroupHeader(
    group: ParallelGroupDefinition,
    memberCount: number,
    prefix?: string
  ): void {
    console.log();
    console.log(
      chalk.bold(
        applyCliLinePrefix(
          prefix,
          `Parallel group ${group.id} — ${memberCount} member(s)`
        )
      )
    );
  }

  /** Renders the current live branch tally for one workflow parallel group. */
  static renderParallelGroupProgress(
    groupId: string,
    running: number,
    completed: number,
    failed: number,
    prefix?: string
  ): void {
    console.log(
      chalk.dim(
        `  ${applyCliLinePrefix(prefix, `Parallel group ${groupId}`)}: ${running} running · ${completed} done · ${failed} failed`
      )
    );
  }

  /** Renders the collapsed aggregate for a step's retry attempts. */
  static renderAttemptGroupSummary(
    stepName: string,
    attemptCount: number,
    totalElapsed: number,
    attempts: TokenStats[] = []
  ): void {
    const tokenTotal = attempts.reduce(
      (sum, tokens) =>
        sum +
        (resolveTokenTotal(tokens.total, tokens.prompt, tokens.completion) ??
          0),
      0
    );
    const tokenCount = attempts.length > 0 ? formatTokenCount(tokenTotal) : "";
    console.log();
    console.log(
      chalk.dim(
        `↻ ${stepName}: ${attemptCount} attempts${tokenCount ? ` · ${tokenCount} total` : ""} · ${totalElapsed}s total`
      )
    );
  }

  /** Renders run identity and persisted run totals after the terminal status. */
  static renderRunSummary(
    runRef: string | undefined,
    tokenTotals: WorkflowTokenTotals | undefined,
    worktree: WorktreeRunProjection | undefined
  ): void {
    if (runRef) console.log(chalk.dim(`Run ID: ${runRef}`));
    const tokenTotal = formatTokenTotal(
      tokenTotals?.total,
      tokenTotals?.coverage
    );
    if (tokenTotal) console.log(chalk.dim(`Tokens: ${tokenTotal} total`));
    if (!worktree) return;

    console.log(chalk.dim(`Worktree: ${worktree.worktreePath}`));
    console.log(chalk.dim(`Branch: ${worktree.branchName}`));
    const switchNotice = worktreeSwitchNotice(worktree);
    if (switchNotice) console.log(chalk.yellow(switchNotice));
    const outcome = formatWorktreeOutcome(worktree);
    if (outcome) {
      const color =
        outcome.severity === WORKTREE_OUTCOME_SEVERITIES.SUCCESS
          ? chalk.green
          : outcome.severity === WORKTREE_OUTCOME_SEVERITIES.WARNING
            ? chalk.yellow
            : chalk.red;
      const marker =
        outcome.severity === WORKTREE_OUTCOME_SEVERITIES.ERROR ? "✗" : "⚠";
      console.log(color(`${marker} ${outcome.text}`));
    }
  }

  /**
   * Picks the stream back up after a harness TUI gives the terminal back:
   * closes any text block the TUI interrupted, restores the cursor and
   * attributes it may have left changed, and announces output held while it
   * ran (see `CliTerminalOutputGate`).
   */
  static renderTerminalReturned(deferredCount: number): void {
    CliTerminalFormatter.flushStreamingBuffer();
    if (process.stdout.isTTY) {
      process.stdout.write("\x1b[?25h\x1b[0m");
    }
    if (deferredCount > 0) {
      console.log();
      console.log(chalk.dim("Output held while the interactive session ran:"));
    }
  }

  /** Renders the caption that starts one finalStep pass in the terminal stream. */
  static renderFinalStepLabel(loopIndex: number, prefix?: string): void {
    console.log();
    console.log(
      `${chalk.blue("│")} ${chalk.dim(applyCliLinePrefix(prefix, formatFinalPassLabel(loopIndex + 1)))}`
    );
  }

  /** Render a complete, redacted dry-run snapshot with diagnostics first. */
  static renderExecutionPreview(
    preview: WorkflowExecutionPreview,
    writeLine: (line: string) => void = (line) => console.log(line)
  ): void {
    preview = secretRedactionService.redactValue(preview);
    writeLine(chalk.bold(`Dry run: ${preview.workflow.name}`));
    writeLine(
      chalk.dim(
        `${preview.workflow.stepCount} step(s) · ${preview.workflow.totalByteCount} payload bytes · ${preview.workflow.workspaceMutationCount} planned workspace mutation(s)`
      )
    );
    writeLine("");

    const limits = preview.steps[0]?.resolvedProperties.limits;
    if (limits) {
      writeLine(chalk.bold("Execution guardrails"));
      writeLine(
        `  Queue steps: ${CliTerminalFormatter.formatPreviewLimit(limits.maxQueueSteps)}`
      );
      writeLine(
        `  Workflow duration: ${CliTerminalFormatter.formatPreviewSeconds(limits.maxExecutionSeconds)}`
      );
      writeLine(
        `  Prompt timeout: ${CliTerminalFormatter.formatPreviewSeconds(limits.maxPromptTimeoutSeconds)}`
      );
      writeLine(
        `  Script timeout: ${CliTerminalFormatter.formatPreviewSeconds(limits.scriptTimeoutSeconds)}`
      );
      writeLine("");
    }

    if (preview.diagnostics.length > 0) {
      writeLine(chalk.bold("Diagnostics"));
      for (const diagnostic of preview.diagnostics) {
        writeLine(
          `${formatDiagnosticSeverity(diagnostic.severity)} ${diagnostic.code}: ${diagnostic.message}`
        );
      }
      writeLine("");
    }

    if (preview.unfinishedSteps?.length) {
      writeLine(chalk.bold("Unfinished steps"));
      for (const unfinished of preview.unfinishedSteps) {
        writeLine(chalk.yellow(`⚠ ${unfinished.message}`));
      }
      writeLine("");
    }

    const limitViolations =
      preview.steps[0]?.resolvedProperties.limits.violations ?? [];
    if (limitViolations.length > 0) {
      writeLine(chalk.bold("Limit violations"));
      for (const violation of limitViolations) {
        writeLine(chalk.yellow(`⚠ ${violation}`));
      }
      writeLine("");
    }

    writeLine(chalk.bold("Steps"));
    CliTerminalFormatter.renderPreviewStepList(preview, "", writeLine);
  }

  /** Renders previewed steps, grouping parallel members under their header. */
  private static renderPreviewStepList(
    preview: Pick<
      WorkflowExecutionPreview,
      "steps" | "parallelGroups" | "parallelGroupPreflights"
    >,
    baseIndent: string,
    writeLine: (line: string) => void
  ): void {
    const renderedGroups = new Set<string>();
    for (const step of preview.steps) {
      const group = step.parallelGroupId
        ? preview.parallelGroups.find(
            (candidate) => candidate.id === step.parallelGroupId
          )
        : undefined;
      if (group && !renderedGroups.has(group.id)) {
        renderedGroups.add(group.id);
        const groupPreflight = preview.parallelGroupPreflights.find(
          (candidate) => candidate.parallelGroupId === group.id
        );
        const effectiveWidth = groupPreflight?.effectiveWidth ?? 1;
        const executableMemberCount =
          groupPreflight?.executableMemberCount ??
          group.endIndex - group.startIndex + 1;
        writeLine(
          `${baseIndent}${chalk.bold(
            `${formatParallelStepsLabel(group)}${group.failFast ? " (failFast)" : ""}`
          )}`
        );
        writeLine(
          `${baseIndent}${chalk.dim(
            effectiveWidth <= 1
              ? "  runs sequentially"
              : `  ${Math.min(executableMemberCount, effectiveWidth)} of ${executableMemberCount} will run concurrently (width ${effectiveWidth})`
          )}`
        );
      }
      CliTerminalFormatter.renderPreviewStep(
        step,
        `Step ${step.stepIndex + 1}`,
        `${baseIndent}${group ? "  " : ""}`,
        writeLine
      );
    }
  }

  /** Renders one previewed step; an inline child nests its own steps under it. */
  private static renderPreviewStep(
    step: StepExecutionPreview,
    label: string,
    indent: string,
    writeLine: (line: string) => void
  ): void {
    const name = step.stepName ? ` — ${step.stepName}` : "";
    writeLine(`${indent}${label}${name} (${step.type})`);
    if (step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.FILE) {
      // The child resolves its own harness and settings when it starts.
      writeLine(
        `${indent}  ${formatSubWorkflowRunsLabel(step.subWorkflow.workflowPath)}`
      );
      writeLine("");
      return;
    }
    if (step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE) {
      const worktree = step.subWorkflow.worktree;
      writeLine(
        `${indent}  ${SUB_WORKFLOW_DASHBOARD_LABELS.previewChildRun}: ${step.subWorkflow.childName}${worktree ? ` · ${SUB_WORKFLOW_DASHBOARD_LABELS.worktreeTitle.toLowerCase()} (${worktree.branch ?? worktree.mode})` : ""}`
      );
      if (step.subWorkflow.note) {
        writeLine(`${indent}  ${step.subWorkflow.note}`);
      }
      const nested = step.subWorkflow.nested;
      if (nested) {
        // The child resolves its own settings per step, so none are shown here.
        writeLine(`${indent}  ${nested.summary}`);
        const nestedIndent = `${indent}    `;
        CliTerminalFormatter.renderPreviewStepList(
          nested,
          nestedIndent,
          writeLine
        );
        if (nested.finalStep) {
          CliTerminalFormatter.renderPreviewStep(
            nested.finalStep,
            formatStepTargetLabel(true, 0),
            nestedIndent,
            writeLine
          );
        }
        writeLine("");
        return;
      }
    }
    writeLine(`${indent}  Harness: ${step.resolvedProperties.harnessId}`);
    if (step.resolvedProperties.model) {
      writeLine(`${indent}  Model: ${step.resolvedProperties.model}`);
    }
    if (step.command) {
      writeLine(
        `${indent}  Command (${COMMAND_DISPLAY_SHELL_LABELS[step.command.displayShell]}): ${step.command.displayCommand}${step.command.promptOnStdin ? " (prompt piped on stdin)" : ""}`
      );
    }
    for (const variable of step.variables) {
      writeLine(`${indent}  Variable: ${variable.name}=${variable.value}`);
    }
    for (const section of step.prompt?.sections ?? []) {
      const includedBytes = section.body
        ? Buffer.byteLength(section.body, "utf8")
        : 0;
      const lineInfo = section.lineCount === null ? "?" : section.lineCount;
      writeLine(
        `${indent}  Payload: ${PREVIEW_PROMPT_CATEGORY_LABELS[section.category]} — ${section.byteCount} bytes, ${lineInfo} lines, chunk ${section.chunkIndex}`
      );
      if (section.body) {
        for (const line of section.body.split("\n")) {
          writeLine(`${indent}    ${line}`);
        }
      }
      if (section.truncationReason) {
        const delivery =
          section.truncationReason === PREVIEW_TRUNCATION_REASONS.REFERENCE
            ? PREVIEW_TRUNCATION_REASON_COPY[
                PREVIEW_TRUNCATION_REASONS.REFERENCE
              ]
            : section.truncationReason ===
                PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE
              ? PREVIEW_TRUNCATION_REASON_COPY[
                  PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE
                ]
              : "the full planned payload remains available to the harness";
        const line = `${indent}    [truncated: showing ${includedBytes} of ${section.byteCount} bytes; reason=${section.truncationReason}; ${delivery}]`;
        writeLine(
          section.truncationReason ===
            PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE
            ? line
            : chalk.yellow(line)
        );
      }
    }
    for (const mutation of step.workspaceMutations) {
      const mutationPath = mutation.path ? ` ${mutation.path}` : "";
      const warning =
        mutation.scope === PREVIEW_MUTATION_SCOPES.SHARED && mutation.warning
          ? ` — ${mutation.warning}`
          : "";
      writeLine(
        `${indent}  Mutation: ${mutation.operation}${mutationPath}${warning}`
      );
    }
    writeLine("");
  }

  private static formatPreviewLimit(limit: number | undefined): string {
    return limit === undefined ? "—" : formatLimitValue(limit);
  }

  private static formatPreviewSeconds(limit: number | undefined): string {
    if (limit === undefined) return "—";
    const formatted = formatLimitValue(limit);
    return formatted === "unlimited" || formatted === "—"
      ? formatted
      : `${formatted} seconds`;
  }

  /** Print the shared run-level reason when execution stopped on a guardrail. */
  static renderGuardrailStopReason(
    stopReason: WorkflowStopReason,
    writeLine: (line: string) => void = (line) => console.log(line)
  ): void {
    writeLine(chalk.yellow(stopReason.message));
  }

  /** One line after the failure output: why the run ended and what to do next. */
  static renderRunEndReason(
    endReason: RunEndReason,
    writeLine: (line: string) => void = (line) => console.log(line)
  ): void {
    if (endReason.kind === RUN_END_REASON_KINDS.COMPLETED) return;
    const where = endReason.step ? ` at step ${endReason.step}` : "";
    const when = endReason.resumeAt
      ? ` (resets ${endReason.resumeAt})`
      : endReason.kind === RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED
        ? " (reset time unknown)"
        : "";
    writeLine(
      `${chalk.yellow(`Ended: ${RUN_END_REASON_LABELS[endReason.kind]}${where}${when}.`)} ${chalk.bold("Next:")} ${endReason.nextCommand}`
    );
  }

  /** One yellow line per warning a run finished with, after its completion line. */
  static renderRunWarnings(
    warnings: readonly RunWarning[],
    writeLine: (line: string) => void = (line) => console.log(line)
  ): void {
    for (const warning of warnings) {
      writeLine(chalk.yellow(`⚠ Completed with warnings: ${warning.message}`));
    }
  }

  /** Why ctrlyoke paused the run at a step boundary, in the run summary. */
  static renderPauseReason(
    pauseReason: WorkflowPauseReason,
    writeLine: (line: string) => void = (line) => console.log(line)
  ): void {
    writeLine(chalk.yellow(pauseReason.message));
  }

  /**
   * Live streaming state — tracks which block type is currently streaming so we
   * print the THINKING header once and write each chunk directly to stdout as it
   * arrives (typewriter effect), rather than buffering and dumping all at once.
   */
  private static _streaming = new Map<
    string,
    {
      type: typeof CLI_EVENT_TYPES.TEXT | typeof CLI_EVENT_TYPES.THINKING;
      label?: string;
      /** Whether the last character written ended with a newline (for TEXT blocks). */
      endsWithNewline: boolean;
    }
  >();

  private static _scriptStreaming = new Map<string, ScriptStreamingState>();
  private static _scriptHeaders = new Set<string>();
  private static _eventStreams = new Map<string, CliEventStream>();
  private static _lastPrintedStreamSlot?: {
    targetKey: string;
    slotIndex: number;
  };

  private static targetKey(target?: CliOutputTarget): string {
    return (
      target?.key ?? (target ? queueTargetKey(target.stepIndex) : "default")
    );
  }

  private static writeTargetPrefix(target?: CliOutputTarget): void {
    if (!target) return;
    process.stdout.write(
      chalk.dim(
        `[${target.stepIndex + 1} ${target.stepName}] ${target.subagentPrefix ?? ""}`
      )
    );
  }

  /** Closes any live streaming block, then starts a target-prefixed event line. */
  private static beginEventOutput(target?: CliOutputTarget): void {
    CliTerminalFormatter.flushStreamingBuffer(target);
    CliTerminalFormatter.writeTargetPrefix(target);
    CliTerminalFormatter._lastPrintedStreamSlot = undefined;
  }

  /** Renders the command, bounded streamed output, and completed script verdict. */
  static renderScriptOutput(
    output: CliOutput,
    target: CliOutputTarget,
    scriptOutput?: ScriptRuntimeOutput
  ): void {
    const sourceLabel = scriptOutputLabel(output);
    if (!sourceLabel) return;

    const key = CliTerminalFormatter.targetKey(target);
    const border = chalk.hex(SCRIPT_OUTPUT_BORDER)("│");
    const headerKey = `${key}:${output.runIndex ?? 0}:${output.attemptIndex ?? 0}:${output.source}`;
    if (!CliTerminalFormatter._scriptHeaders.has(headerKey)) {
      CliTerminalFormatter.flushStreamingBuffer(target);
      console.log(
        `${border} ${chalk.bold(`[${scriptHeaderLabel(output) ?? sourceLabel}]`)}${target.stepName ? ` ${target.stepName}` : ""}`
      );
      CliTerminalFormatter._scriptHeaders.add(headerKey);
    }
    let state = CliTerminalFormatter._scriptStreaming.get(key);
    const outputText = scriptOutput ? getScriptOutputText(scriptOutput) : "";

    if (output.isStreaming) {
      CliTerminalFormatter.flushStreamingBuffer(target);
      if (output.cliCommand !== undefined) {
        CliTerminalFormatter.printCommandLine(
          border,
          output.cliCommand,
          output.workingDirectory,
          output.cliCommandSentToRunningTerminal
        );
      }
      const chunk = output.scriptOutput?.stdout ?? "";
      if (chunk) {
        if (!state) {
          state = {
            shownChars: 0,
            shownLines: 0,
            totalChars: 0,
            totalLines: 0,
            endsWithNewline: true,
          };
          CliTerminalFormatter._scriptStreaming.set(key, state);
          console.log(`${border} ${chalk.dim(`${sourceLabel} output:`)}`);
        }
        CliTerminalFormatter.writeBoundedScriptChunk(chunk, state);
      }
      return;
    }

    // Streamed chunks carry stdout only, so stderr still needs printing after a
    // stream; a completed-only render prints the whole text (stderr included).
    const streamedStdout = state !== undefined;
    if (!state && outputText) {
      state = {
        shownChars: 0,
        shownLines: 0,
        totalChars: 0,
        totalLines: 0,
        endsWithNewline: true,
      };
      CliTerminalFormatter._scriptStreaming.set(key, state);
      CliTerminalFormatter.flushStreamingBuffer(target);
      console.log(`${border} ${chalk.dim(`${sourceLabel} output:`)}`);
      CliTerminalFormatter.writeBoundedScriptChunk(outputText, state);
    }

    if (state) {
      const stderr = streamedStdout ? (scriptOutput?.stderr?.trim() ?? "") : "";
      if (stderr) {
        const unstreamedText = `${state.endsWithNewline ? "" : "\n"}${stderr}`;
        CliTerminalFormatter.writeBoundedScriptChunk(unstreamedText, state);
      }
      if (!state.endsWithNewline) process.stdout.write("\n");
      const omittedLines = Math.max(0, state.totalLines - state.shownLines);
      const omittedChars = Math.max(0, state.totalChars - state.shownChars);
      if (omittedLines > 0 || omittedChars > 0) {
        const detail = formatOmittedDetail(omittedLines, omittedChars);
        console.log(
          `${border} ${chalk.yellow(formatTruncationNotice(`script output truncated: ${detail}`))}`
        );
      }
    }

    if (output.scriptVerdict) {
      CliTerminalFormatter.renderScriptVerdict(
        output.scriptVerdict,
        sourceLabel,
        border
      );
    }
    CliTerminalFormatter._scriptStreaming.delete(key);
    CliTerminalFormatter._scriptHeaders.delete(headerKey);
  }

  private static writeBoundedScriptChunk(
    chunk: string,
    state: ScriptStreamingState
  ): void {
    state.totalChars += chunk.length;
    const endsWithNewline = state.endsWithNewline;
    state.totalLines += countNewOutputLines(chunk, endsWithNewline);
    state.endsWithNewline = chunk.endsWith("\n");

    const remainingChars = Math.max(
      0,
      MAX_SCRIPT_OUTPUT_CHARS - state.shownChars
    );
    const remainingLines = Math.max(
      0,
      MAX_SCRIPT_OUTPUT_LINES - state.shownLines
    );
    if (remainingChars === 0 || (remainingLines === 0 && endsWithNewline)) {
      return;
    }

    let visible = chunk.slice(0, remainingChars);
    const visibleLines = countNewOutputLines(visible, endsWithNewline);
    if (remainingLines === 0 && !endsWithNewline) {
      // The already displayed partial line still has room for its remaining
      // characters and terminator. Stop after that newline so later lines do
      // not cross the output limit.
      const newlineIndex = visible.indexOf("\n");
      if (newlineIndex >= 0) {
        visible = visible.slice(0, newlineIndex + 1);
      }
    } else if (visibleLines > remainingLines) {
      const pieces = visible.split("\n");
      visible = pieces.slice(0, remainingLines).join("\n");
    }
    if (!visible) return;

    process.stdout.write(visible);
    state.shownChars += visible.length;
    state.shownLines += countNewOutputLines(visible, endsWithNewline);
  }

  private static renderScriptVerdict(
    verdict: ScriptVerdict,
    sourceLabel: string,
    border: string
  ): void {
    const presentation = scriptOutcomePresentation(verdict.outcome);
    const display = resolveVerdictDisplay(verdict);
    const summary = formatVerdictSummary(sourceLabel, verdict);
    console.log(
      `${border} ${presentation.color(`${presentation.icon} ${presentation.label}`)} ${chalk.dim(`— ${summary}`)}`
    );
    console.log(`${border}   Compare: ${scriptCompareLabel(verdict)}`);
    if (display.expected !== undefined) {
      CliTerminalFormatter.writeBoundedScriptField(
        "Expected",
        display.expected,
        border
      );
    }
    CliTerminalFormatter.writeBoundedScriptField(
      "Actual",
      display.actual || "∅",
      border
    );
    console.log(
      `${border}   Result: ${presentation.label}${verdict.timedOut ? " (timed out)" : ""}`
    );
    console.log(
      `${border}   Action: ${verdict.action}${verdict.actionDetail ? ` (${verdict.actionDetail})` : ""}`
    );
    console.log(
      `${border}   Exit code: ${verdict.exitCode === undefined ? "—" : verdict.exitCode}`
    );
    console.log(
      `${border}   Duration: ${(verdict.durationMs / 1000).toFixed(1)}s`
    );
    console.log(`${border}   Timed out: ${verdict.timedOut ? "yes" : "no"}`);
    if (verdict.error) {
      CliTerminalFormatter.writeBoundedScriptField(
        "Error",
        verdict.error,
        border,
        chalk.red
      );
    }
    console.log();
  }

  private static writeBoundedScriptField(
    label: string,
    value: string,
    border: string,
    color: (text: string) => string = (text) => text
  ): void {
    const charLimited = value.slice(0, MAX_SCRIPT_VERDICT_FIELD_CHARS);
    const lines = charLimited.split("\n");
    const visibleLines = lines.slice(0, MAX_SCRIPT_VERDICT_FIELD_LINES);
    const visible = visibleLines.join("\n");
    const omittedLines = Math.max(
      0,
      value.split("\n").length - visibleLines.length
    );
    const omittedChars = Math.max(0, value.length - visible.length);
    const firstLine = visibleLines[0] ?? "";
    console.log(`${border}   ${label}: ${color(firstLine)}`);
    for (const line of visibleLines.slice(1)) {
      console.log(`${border}     ${color(line)}`);
    }
    if (omittedLines > 0 || omittedChars > 0) {
      const detail = formatOmittedDetail(omittedLines, omittedChars);
      console.log(
        `${border}     ${chalk.yellow(formatTruncationNotice(detail))}`
      );
    }
  }

  /**
   * Close the current streaming block by writing its trailing newline separator.
   * Call this when the prompt completes or when a non-TEXT/THINKING event arrives.
   */
  static flushStreamingBuffer(target?: CliOutputTarget): void {
    if (target) {
      if (
        !CliTerminalFormatter._streaming.has(
          CliTerminalFormatter.targetKey(target)
        )
      ) {
        return;
      }
      CliTerminalFormatter._streaming.delete(
        CliTerminalFormatter.targetKey(target)
      );
    } else if (CliTerminalFormatter._streaming.size === 0) {
      return;
    } else {
      CliTerminalFormatter._streaming.clear();
    }
    // End the block with a blank line separator
    process.stdout.write("\n\n");
  }

  /**
   * Renders an array of CLI events to stdout with chalk formatting.
   */
  static renderEvents(events: CliEvent[], target?: CliOutputTarget): void {
    const key = CliTerminalFormatter.targetKey(target);
    let stream = CliTerminalFormatter._eventStreams.get(key);
    if (!stream) {
      stream = new CliEventStream(key, target);
      CliTerminalFormatter._eventStreams.set(key, stream);
    }
    stream.append(events);
  }

  static renderHistoryEvents(
    events: CliEvent[],
    target: CliOutputTarget,
    maxSlots?: number
  ): number {
    const stream = new CliEventStream(
      target.key ?? target.stepIndex.toString(),
      target,
      maxSlots
    );
    stream.append(events);
    stream.finish();
    return stream.slotCount;
  }

  /**
   * Settles a target's attempt output when its prompt completes. The stream
   * itself stays alive so post-completion follow-up activity still pairs.
   */
  static finishEventStream(target: CliOutputTarget): void {
    const stream = CliTerminalFormatter._eventStreams.get(
      CliTerminalFormatter.targetKey(target)
    );
    if (stream) stream.finish();
    else CliTerminalFormatter.flushStreamingBuffer(target);
  }

  /** Starts a fresh stream for a target's new attempt. */
  static replaceEventStream(target: CliOutputTarget): void {
    const key = CliTerminalFormatter.targetKey(target);
    CliTerminalFormatter._eventStreams.get(key)?.dispose();
    CliTerminalFormatter._eventStreams.set(
      key,
      new CliEventStream(key, target)
    );
  }

  static disposeEventStreams(): void {
    for (const stream of CliTerminalFormatter._eventStreams.values()) {
      stream.dispose();
    }
    CliTerminalFormatter._eventStreams.clear();
    CliTerminalFormatter._lastPrintedStreamSlot = undefined;
  }

  /** Render the first, possibly still-running, half of a normalized slot. */
  static renderStreamHeader(
    event: CliEvent,
    target: CliOutputTarget | undefined,
    running: boolean,
    targetKey: string,
    slotIndex: number
  ): void {
    event = secretRedactionService.redactValue(event);
    const data = event.data as unknown as Record<string, unknown>;
    CliTerminalFormatter.beginEventOutput(target);
    switch (event.type) {
      case CLI_EVENT_TYPES.BASH_COMMAND:
        console.log(
          chalk.yellow(`$ ${String(data.command ?? "")}${running ? " …" : ""}`)
        );
        break;
      case CLI_EVENT_TYPES.FILE_EDIT:
        console.log(
          chalk.cyan(`~ ${String(data.path ?? "")}${running ? " …" : ""}`)
        );
        break;
      case CLI_EVENT_TYPES.FILE_WRITE:
        console.log(
          chalk.green(`+ ${String(data.path ?? "")}${running ? " …" : ""}`)
        );
        break;
      case CLI_EVENT_TYPES.FILE_READ:
        console.log(
          chalk.dim(
            `~ ${getFileReadHeaderText(event.data as FileReadData)}${running ? " …" : ""}`
          )
        );
        break;
      case CLI_EVENT_TYPES.MCP_TOOL_CALL:
        console.log(
          chalk.magenta(
            formatMcpToolLabel(
              String(data.server ?? ""),
              String(data.tool ?? "")
            )
          ) + (running ? " …" : "")
        );
        break;
      case CLI_EVENT_TYPES.TOOL_CALL:
        {
          const call = event.data as ToolCall;
          const spawn = call.subagentSpawn;
          const label =
            spawn?.children
              ?.map((child) => child.label ?? child.agentId)
              .join(", ") ??
            spawn?.agentType ??
            (typeof data.parameters === "object" &&
            data.parameters !== null &&
            "description" in data.parameters
              ? String((data.parameters as Record<string, unknown>).description)
              : undefined);
          console.log(
            chalk.yellow(
              `⚙ ${String(data.name ?? "")}${label ? ` · ${label}` : ""}${running ? " …" : ""}`
            )
          );
        }
        break;
      default:
        CliTerminalFormatter.renderEvent(event, target);
        return;
    }
    CliTerminalFormatter._lastPrintedStreamSlot = { targetKey, slotIndex };
  }

  static noteStreamSlot(targetKey: string, slotIndex: number): void {
    CliTerminalFormatter._lastPrintedStreamSlot = { targetKey, slotIndex };
  }

  private static renderBashBody(
    data: BashCommandData,
    includeHeader: boolean
  ): void {
    if (includeHeader && data.command)
      console.log(chalk.yellow("$ " + data.command));
    if (data.output) {
      const output = boundBashOutput(data.output);
      process.stdout.write(output);
      if (!output.endsWith("\n")) process.stdout.write("\n");
    }
    if (data.error) {
      const error = boundBashOutput(data.error);
      process.stdout.write(chalk.red(error));
      if (!error.endsWith("\n")) process.stdout.write("\n");
    }
    if (data.exitCode !== undefined && data.exitCode !== 0) {
      console.log(chalk.red("✗ exit " + data.exitCode));
    } else if (data.exitCode === 0) {
      console.log(chalk.green("✓"));
    }
    console.log();
  }

  private static renderFileEditBody(
    data: FileEditData,
    includeHeader: boolean
  ): void {
    if (data.status === OPERATION_STATUS.FAILED) {
      const errDetail = data.error ? chalk.dim(" — " + data.error) : "";
      console.log(chalk.red("✗ Edit failed: " + data.path) + errDetail);
      console.log();
    } else {
      if (includeHeader) console.log(chalk.cyan("~ " + data.path));
      if (hasFileEditDiff(data)) {
        renderDiffBlock(data);
      } else {
        console.log(chalk.dim("  (no diff recorded)"));
      }
      console.log();
    }
  }

  /** Render only a completion body; the call/header has already been printed. */
  static renderStreamBody(
    headerEvent: CliEvent,
    completionEvent: CliEvent,
    target: CliOutputTarget | undefined,
    targetKey: string,
    slotIndex: number
  ): void {
    if (headerEvent.type === CLI_EVENT_TYPES.TOOL_CALL) {
      const call = completionEvent.data as ToolCall;
      if (call.subagentSpawn) {
        CliTerminalFormatter.beginEventOutput(target);
        const state = call.subagentSpawn.state;
        console.log(
          chalk.dim(
            `  ${state === SUBAGENT_SPAWN_STATES.COMPLETED ? "✓" : state === SUBAGENT_SPAWN_STATES.FAILED ? "✗" : "•"} Subagents ${state}`
          )
        );
        CliTerminalFormatter._lastPrintedStreamSlot = { targetKey, slotIndex };
        return;
      }
    }
    if (
      CliTerminalFormatter._lastPrintedStreamSlot?.targetKey !== targetKey ||
      CliTerminalFormatter._lastPrintedStreamSlot.slotIndex !== slotIndex
    ) {
      const data = headerEvent.data as unknown as Record<string, unknown>;
      CliTerminalFormatter.beginEventOutput(target);
      if (headerEvent.type === CLI_EVENT_TYPES.BASH_COMMAND) {
        console.log(chalk.yellow(`$ ${String(data.command ?? "")}`));
      } else if (headerEvent.type === CLI_EVENT_TYPES.FILE_EDIT) {
        console.log(chalk.cyan(`~ ${String(data.path ?? "")}`));
      } else if (headerEvent.type === CLI_EVENT_TYPES.FILE_WRITE) {
        console.log(chalk.green(`+ ${String(data.path ?? "")}`));
      } else if (headerEvent.type === CLI_EVENT_TYPES.FILE_READ) {
        console.log(
          chalk.dim(
            `~ ${getFileReadHeaderText(headerEvent.data as FileReadData)}`
          )
        );
      } else {
        CliTerminalFormatter.renderStreamHeader(
          headerEvent,
          target,
          false,
          targetKey,
          slotIndex
        );
      }
    }
    if (headerEvent.type === CLI_EVENT_TYPES.BASH_COMMAND) {
      CliTerminalFormatter.renderBashBody(
        completionEvent.data as BashCommandData,
        false
      );
    } else if (headerEvent.type === CLI_EVENT_TYPES.FILE_EDIT) {
      CliTerminalFormatter.renderFileEditBody(
        completionEvent.data as FileEditData,
        false
      );
    } else if (headerEvent.type === CLI_EVENT_TYPES.FILE_WRITE) {
      const data = completionEvent.data as FileWriteData;
      if (data.status === OPERATION_STATUS.FAILED) {
        const errDetail = data.error ? chalk.dim(" — " + data.error) : "";
        console.log(chalk.red("✗ Write failed: " + data.path) + errDetail);
        console.log();
      } else {
        renderDiffBlock({
          path: data.path,
          oldContent: "",
          newContent: data.content,
        });
        console.log();
      }
    } else if (headerEvent.type === CLI_EVENT_TYPES.FILE_READ) {
      const data = completionEvent.data as FileReadData;
      if (data.status === OPERATION_STATUS.FAILED) {
        const errDetail = data.error ? chalk.dim(" — " + data.error) : "";
        console.log(
          chalk.red("✗ Read failed: " + getFileReadHeaderText(data)) + errDetail
        );
        console.log();
      }
    } else if (headerEvent.type === CLI_EVENT_TYPES.MCP_TOOL_CALL) {
      renderMcpToolBody(completionEvent.data as McpToolCallData, false);
    } else {
      CliTerminalFormatter.renderEvent(completionEvent, target);
    }
    CliTerminalFormatter._lastPrintedStreamSlot = { targetKey, slotIndex };
  }

  static renderStreamingChunk(chunk: string, target?: CliOutputTarget): void {
    if (!chunk) return;
    const key = CliTerminalFormatter.targetKey(target);
    const existing = CliTerminalFormatter._streaming.get(key);
    if (!existing || existing.type !== CLI_EVENT_TYPES.TEXT) {
      CliTerminalFormatter.beginEventOutput(target);
      CliTerminalFormatter._streaming.set(key, {
        type: CLI_EVENT_TYPES.TEXT,
        endsWithNewline: false,
      });
    } else if (existing.endsWithNewline) {
      CliTerminalFormatter.writeTargetPrefix(target);
    }
    process.stdout.write(chunk);
    CliTerminalFormatter._lastPrintedStreamSlot = undefined;
    const state = CliTerminalFormatter._streaming.get(key);
    if (state) state.endsWithNewline = chunk.endsWith("\n");
  }

  static renderEvent(event: CliEvent, target?: CliOutputTarget): void {
    event = secretRedactionService.redactValue(event);
    const key = CliTerminalFormatter.targetKey(target);
    if (
      event.type !== CLI_EVENT_TYPES.TEXT &&
      event.type !== CLI_EVENT_TYPES.THINKING
    ) {
      // Close any live TEXT/THINKING block, but leave the target prefix to the
      // branch that actually prints: USER_STEER and guarded no-op branches emit
      // nothing, and an eager prefix would dangle into the next line.
      CliTerminalFormatter.flushStreamingBuffer(target);
    }
    switch (event.type) {
      case CLI_EVENT_TYPES.TEXT: {
        const data = event.data as TextData;
        if (!data.text) break;
        const s = CliTerminalFormatter._streaming.get(key);
        if (!s || s.type !== CLI_EVENT_TYPES.TEXT) {
          // End any prior THINKING block, then start streaming TEXT
          CliTerminalFormatter.beginEventOutput(target);
          CliTerminalFormatter._streaming.set(key, {
            type: CLI_EVENT_TYPES.TEXT,
            endsWithNewline: false,
          });
        }
        const text = target?.subagentPrefix
          ? data.text.replace(/\n(?=.)/g, `\n${target.subagentPrefix}`)
          : data.text;
        if (s?.endsWithNewline && target?.subagentPrefix) {
          CliTerminalFormatter.writeTargetPrefix(target);
        }
        process.stdout.write(text);
        const state = CliTerminalFormatter._streaming.get(key);
        if (state) state.endsWithNewline = data.text.endsWith("\n");
        break;
      }

      case CLI_EVENT_TYPES.THINKING: {
        const data = event.data as ThinkingBlock;
        if (data.redacted) {
          // A whole provider item, not a streamed delta: print its own
          // header carrying the reasoning metadata, then its summary.
          CliTerminalFormatter.beginEventOutput(target);
          const body = data.text
            ? `\n  ${data.text.replace(/\n/g, "\n  ")}`
            : "";
          process.stdout.write(
            chalk.dim(`● ${formatThinkingLabel(data)}${body}`)
          );
          // Keyed by the full label so no later delta streams under it.
          CliTerminalFormatter._streaming.set(key, {
            type: CLI_EVENT_TYPES.THINKING,
            label: formatThinkingLabel(data),
            endsWithNewline: false,
          });
          break;
        }
        if (!data.text) break;
        const label = data.label ?? "Thinking";
        const s = CliTerminalFormatter._streaming.get(key);
        if (
          !s ||
          s.type !== CLI_EVENT_TYPES.THINKING ||
          (s.label ?? "Thinking") !== label
        ) {
          // End any prior block, print header once, then start streaming this THINKING block
          CliTerminalFormatter.beginEventOutput(target);
          process.stdout.write(chalk.dim(`● ${label}\n  `));
          CliTerminalFormatter._streaming.set(key, {
            type: CLI_EVENT_TYPES.THINKING,
            label,
            endsWithNewline: false,
          });
        }
        // Indent newlines within the chunk to keep thinking text aligned under the header
        process.stdout.write(chalk.dim(data.text.replace(/\n/g, "\n  ")));
        const state = CliTerminalFormatter._streaming.get(key);
        if (state) state.endsWithNewline = data.text.endsWith("\n");
        break;
      }

      case CLI_EVENT_TYPES.BASH_COMMAND: {
        CliTerminalFormatter.beginEventOutput(target);
        const data = event.data as BashCommandData;
        CliTerminalFormatter.renderBashBody(data, true);
        break;
      }

      case CLI_EVENT_TYPES.FILE_EDIT: {
        const data = event.data as FileEditData;
        if (!data.path) break;
        CliTerminalFormatter.beginEventOutput(target);
        if (data.status === OPERATION_STATUS.INITIATED) {
          console.log(chalk.dim("  ~ Editing " + data.path + "…"));
        } else if (data.status === OPERATION_STATUS.FAILED) {
          CliTerminalFormatter.renderFileEditBody(data, false);
        } else {
          CliTerminalFormatter.renderFileEditBody(data, true);
        }
        break;
      }

      case CLI_EVENT_TYPES.FILE_WRITE: {
        const data = event.data as FileWriteData;
        if (!data.path) break;
        CliTerminalFormatter.beginEventOutput(target);
        if (data.status === OPERATION_STATUS.INITIATED) {
          console.log(chalk.dim("  + Writing " + data.path + "…"));
        } else if (data.status === OPERATION_STATUS.FAILED) {
          const errDetail = data.error ? chalk.dim(" — " + data.error) : "";
          console.log(chalk.red("✗ Write failed: " + data.path) + errDetail);
          console.log();
        } else {
          console.log(chalk.green("+ " + data.path));
          renderDiffBlock({
            path: data.path,
            oldContent: "",
            newContent: data.content,
          });
          console.log();
        }
        break;
      }

      case CLI_EVENT_TYPES.FILE_READ: {
        const data = event.data as FileReadData;
        if (!data.path) break;
        CliTerminalFormatter.beginEventOutput(target);
        if (data.status === OPERATION_STATUS.FAILED) {
          const errDetail = data.error ? chalk.dim(" — " + data.error) : "";
          console.log(
            chalk.red("✗ Read failed: " + getFileReadHeaderText(data)) +
              errDetail
          );
          console.log();
        } else {
          console.log(chalk.dim("~ " + getFileReadHeaderText(data)));
        }
        break;
      }

      case CLI_EVENT_TYPES.FILE_DELETE: {
        const data = event.data as FileDeleteData;
        if (!data.path) break;
        CliTerminalFormatter.beginEventOutput(target);
        if (data.success === false) {
          const errDetail = data.error ? chalk.dim(" — " + data.error) : "";
          console.log(chalk.red("✗ Delete failed: " + data.path) + errDetail);
        } else {
          console.log(chalk.red("- " + data.path));
        }
        console.log();
        break;
      }

      case CLI_EVENT_TYPES.MCP_TOOL_CALL: {
        const data = event.data as McpToolCallData;
        if (data.server && data.tool) {
          CliTerminalFormatter.beginEventOutput(target);
          renderMcpToolBody(data, true);
        }
        break;
      }

      case CLI_EVENT_TYPES.WEB_SEARCH: {
        const data = event.data as WebSearchData;
        if (data.query) {
          CliTerminalFormatter.beginEventOutput(target);
          if (data.error) {
            writeEventLine(chalk.red(`✗ "${data.query}"`), chalk.red);
            writeBoundedEventDetail(
              data.error,
              MAX_EVENT_DETAIL_LINES,
              "  ",
              chalk.red,
              chalk.red
            );
          } else {
            console.log(chalk.blue('⌕ "' + data.query + '"'));
          }
          console.log();
        }
        break;
      }

      case CLI_EVENT_TYPES.TOOL_CALL: {
        const data = event.data as ToolCall;
        if (data.name) {
          CliTerminalFormatter.beginEventOutput(target);
          const params = data.parameters
            ? truncateEventText(JSON.stringify(data.parameters), 80)
            : "";
          console.log(
            chalk.yellow("⚙ " + data.name) +
              (params ? " " + chalk.dim(params) : "")
          );
          if (data.result) {
            const text = getToolResultText(data.result);
            const color = data.result.success ? chalk.dim : chalk.red;
            writeBoundedEventDetail(
              text,
              MAX_EVENT_DETAIL_LINES,
              "  ⎿  ",
              color,
              color
            );
          }
          console.log();
        }
        break;
      }

      case CLI_EVENT_TYPES.TOOL_RESULT: {
        const data = event.data as ToolResultData;
        if (data.result) {
          CliTerminalFormatter.beginEventOutput(target);
          const text = getToolResultText(data.result);
          const color = data.result.success ? chalk.dim : chalk.red;
          writeBoundedEventDetail(
            text,
            MAX_EVENT_DETAIL_LINES,
            "  ⎿  ",
            color,
            color
          );
        }
        break;
      }

      case CLI_EVENT_TYPES.ASK_USER_QUESTION: {
        CliTerminalFormatter.beginEventOutput(target);
        const data = event.data as AskUserQuestionData;
        const heading = data.declined
          ? formatAskUserQuestionDecline(data.declined)
          : data.status === OPERATION_STATUS.COMPLETED
            ? `Answered ${formatAskUserQuestionCount(data.questions.length)}`
            : `Asked ${formatAskUserQuestionCount(data.questions.length)}`;
        writeEventLine(chalk.bold(heading));

        for (const [questionIndex, question] of data.questions.entries()) {
          if (questionIndex > 0) writeEventLine(chalk.dim("────────"));
          const header = question.header
            ? chalk.dim(` [${question.header}]`)
            : "";
          const selectedOption = question.options.find(
            (option) => option.label === question.answer
          );
          const questionLines = question.question.split(/\r?\n/);
          writeEventLine(`${questionLines[0]}${header}`);
          for (const line of questionLines.slice(1)) {
            writeEventLine(chalk.dim(`  ${line}`));
          }

          for (const option of question.options) {
            const selected = option.label === question.answer;
            const marker = selected ? chalk.green("✓") : chalk.dim("○");
            const description = option.description
              ? chalk.dim(` — ${option.description}`)
              : "";
            writeEventLine(`  ${marker} ${option.label}${description}`);
            if (option.preview) {
              writeBoundedEventDetail(
                option.preview,
                MAX_EVENT_DETAIL_LINES,
                "    ",
                chalk.cyan
              );
            }
          }

          if (question.answerPreview && !selectedOption?.preview) {
            writeBoundedEventDetail(
              question.answerPreview,
              MAX_EVENT_DETAIL_LINES,
              "    "
            );
          }

          if (question.answer !== undefined) {
            writeEventLine(chalk.dim(`  ⎿ Answer: ${question.answer}`));
          }
          if (question.notes) {
            writeEventLine(chalk.dim(`  ⎿ Note: ${question.notes}`));
          }
        }

        if (data.declined) {
          writeEventLine(
            chalk.red(`  ⎿ ${formatAskUserQuestionDecline(data.declined)}`)
          );
          if (data.declined.feedback) {
            writeBoundedEventDetail(
              data.declined.feedback,
              MAX_EVENT_DETAIL_LINES,
              "    "
            );
          }
        }
        console.log();
        break;
      }

      case CLI_EVENT_TYPES.COMPACTION: {
        CliTerminalFormatter.beginEventOutput(target);
        const data = event.data as CompactionData;
        const tokenInfo =
          data.preTokens !== undefined && data.postTokens !== undefined
            ? ` — ${data.preTokens.toLocaleString()} → ${data.postTokens.toLocaleString()} tokens`
            : data.preTokens !== undefined
              ? ` — ${data.preTokens.toLocaleString()} tokens compacted`
              : "";
        writeEventLine(
          chalk.dim(`Conversation compacted (${data.trigger})${tokenInfo}`),
          chalk.magenta
        );
        if (data.summary) {
          writeBoundedEventDetail(
            data.summary,
            MAX_EVENT_DETAIL_LINES,
            "  ",
            chalk.magenta
          );
        }
        console.log();
        break;
      }

      case CLI_EVENT_TYPES.FOLLOW_UP_RESUMED: {
        CliTerminalFormatter.beginEventOutput(target);
        const data = event.data as FollowUpResumedData;
        const timestamp = data.resumedAt
          ? new Date(data.resumedAt).toLocaleTimeString()
          : "";
        writeEventLine(
          chalk.dim(
            `── Follow-up resumed${timestamp ? ` (${timestamp})` : ""}`
          ),
          chalk.blue
        );
        break;
      }

      case CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD: {
        CliTerminalFormatter.beginEventOutput(target);
        const data = event.data as BackgroundWorkHoldData;
        const timestamp = data.heldAt
          ? new Date(data.heldAt).toLocaleTimeString()
          : "";
        writeEventLine(
          chalk.yellow(
            `⏸ ${getBackgroundWorkHoldHeadline(data)}${timestamp ? ` (${timestamp})` : ""}`
          ),
          chalk.yellow
        );
        for (const task of data.pendingTasks) {
          const { name, meta, command } = getBackgroundTaskLabel(task);
          writeEventLine(
            `  • ${name}${meta ? chalk.dim(` (${meta})`) : ""}`,
            chalk.yellow
          );
          if (command) {
            writeEventLine(chalk.dim(`    $ ${command}`), chalk.yellow);
          }
        }
        break;
      }

      case CLI_EVENT_TYPES.BACKGROUND_WORK_ABANDONED: {
        CliTerminalFormatter.beginEventOutput(target);
        const data = event.data as BackgroundWorkAbandonedData;
        writeEventLine(
          chalk.yellow(
            `⚠ ${getBackgroundWorkAbandonedNotice(data.pendingTasks)}`
          ),
          chalk.yellow
        );
        break;
      }

      case CLI_EVENT_TYPES.USER_STEER: {
        CliTerminalFormatter.beginEventOutput(target);
        const data = event.data as UserSteerData;
        if (data.attribution === USER_STEER_ATTRIBUTIONS.SYSTEM) {
          writeEventLine(chalk.dim("● System message"), chalk.dim);
        } else {
          writeEventLine(chalk.blue("● User message"), chalk.blue);
        }
        writeBoundedEventDetail(data.text, MAX_PREVIEW_LINES, "  ");
        console.log();
        break;
      }

      case CLI_EVENT_TYPES.TERMINAL_OUTPUT: {
        CliTerminalFormatter.beginEventOutput(target);
        const data = event.data as { text: string; reason: string };
        writeEventLine(
          chalk.yellow(`● Terminal output (${data.reason})`),
          chalk.yellow
        );
        writeBoundedEventDetail(data.text, MAX_PREVIEW_LINES, "  ");
        console.log();
        break;
      }

      case CLI_EVENT_TYPES.CONTEXT_WINDOW_SYNC:
        break;

      default: {
        const exhaustiveCheck: never = event.type;
        void exhaustiveCheck;
        break;
      }
    }
  }

  /** Prints a command/sent-prompt block, mirroring the dashboard's command row. */
  private static printCommandLine(
    border: string,
    command: string,
    workingDirectory: string | undefined,
    sentToRunningTerminal: boolean | undefined
  ): void {
    const { header, body } = getCliCommandDisplayParts(
      command,
      workingDirectory,
      sentToRunningTerminal
    );
    if (header) console.log(`${border} ${chalk.bold.dim(header)}`);
    console.log(`${border} ${chalk.dim(body)}`);
    console.log();
  }

  /**
   * Renders the step header (step N/M, prompt preview) or CLI command line.
   * Called twice per attempt: first without cliCommand (show header + prompt),
   * then with cliCommand (show the harness command being run).
   */
  static renderPromptHeader(data: CliPromptHeaderData): void {
    CliTerminalFormatter._lastPrintedStreamSlot = undefined;
    const {
      stepIndex,
      stepName,
      totalSteps,
      promptText,
      attemptIndex,
      runIndex,
      cliCommand,
      workingDirectory,
      cliCommandSentToRunningTerminal,
      includeStepPosition = true,
    } = data;

    if (cliCommand !== undefined) {
      // Second fire — print the CLI command with a yellow left border (mirrors border-l-output-command-border)
      CliTerminalFormatter.printCommandLine(
        chalk.yellow("│"),
        cliCommand,
        workingDirectory,
        cliCommandSentToRunningTerminal
      );
      return;
    }

    // First fire — print step divider, step label, and a prompt preview
    console.log();
    console.log(chalk.dim("─".repeat(52)));

    // Blue left border mirrors border-l-output-prompt-border in the webview
    const border = chalk.blue("│");

    const executionLabel = [
      runIndex > 0 ? `Re-run ${runIndex}` : "",
      attemptIndex > 0 ? `Retry ${attemptIndex}` : "",
    ]
      .filter((label) => label.length > 0)
      .join(" · ");
    const selectorSuffix =
      data.stepSelector !== undefined ? ` (--step ${data.stepSelector})` : "";
    const stepLabel = includeStepPosition
      ? `Step ${stepIndex + 1}/${totalSteps}${selectorSuffix} — ${stepName}`
      : `${stepName}${selectorSuffix}`;
    if (executionLabel) {
      console.log(
        `${border} ${chalk.yellow(`${executionLabel} — ${stepLabel}`)}`
      );
    } else {
      console.log(`${border} ${chalk.bold(stepLabel)}`);
    }

    if (data.harness) {
      console.log(
        `${border} ${chalk.dim("Harness: ")}${chalk.yellow(data.harness)}`
      );
    }
    if (data.model) {
      console.log(`${border} ${chalk.dim("Model: ")}${chalk.dim(data.model)}`);
    }

    // Show a bounded prompt preview; the complete prompt remains in events.jsonl.
    const lines = promptText.trimEnd().split("\n");
    const previewLines = lines.slice(0, MAX_PREVIEW_LINES);
    const truncated = lines.length > MAX_PREVIEW_LINES;
    for (const line of previewLines) {
      console.log(`${border} ${chalk.dim(line)}`);
    }
    if (truncated) {
      console.log(
        `${border} ${chalk.dim(
          formatTruncationNotice(
            `${lines.length - previewLines.length} more lines`
          )
        )}`
      );
    }
    console.log();
  }

  /**
   * Renders a workflow status message (end condition result, retry notification, etc.)
   * using severity-appropriate chalk colour.
   */
  static renderStatusMessage(
    message: string,
    severity: string,
    prefix?: string
  ): void {
    CliTerminalFormatter._lastPrintedStreamSlot = undefined;
    CliTerminalFormatter.flushStreamingBuffer();
    message = applyCliLinePrefix(prefix, message);
    if (severity === STATUS_MESSAGE_SEVERITY.ERROR) {
      // Red left border mirrors border-l-severity-error in the webview
      console.log(`${chalk.red("│")} ${chalk.red("✗ " + message)}`);
    } else if (severity === STATUS_MESSAGE_SEVERITY.WARNING) {
      // Yellow left border mirrors border-l-severity-warning in the webview
      console.log(`${chalk.yellow("│")} ${chalk.yellow("⚠ " + message)}`);
    } else {
      // Cyan left border mirrors border-l-severity-info in the webview
      console.log(`${chalk.cyan("│")} ${chalk.dim("ℹ " + message)}`);
    }
  }

  /**
   * Renders per-prompt statistics (tokens, session ID, elapsed time) to stdout
   * after a prompt completes, mirroring the stats section of the webview's CliOutput component.
   */
  static renderStats(data: PromptAttemptStats): void {
    CliTerminalFormatter._lastPrintedStreamSlot = undefined;
    const parts: string[] = [];

    if (data.tokens) {
      const {
        prompt,
        completion,
        cached,
        cacheCreated,
        contextWindowUsed,
        contextWindowSize,
        total: reportedTotal,
        compactionCount,
        cost,
      } = data.tokens;
      const total = resolveTokenTotal(reportedTotal, prompt, completion);
      const totalLabel = formatTokenCount(total);
      const tokenBreakdown = formatTokenBreakdown({
        input: prompt,
        output: completion,
        total: reportedTotal,
        harness: data.harness,
        cached,
        cacheCreated,
      });
      const compactionLabel =
        compactionCount !== undefined && compactionCount > 0
          ? `Compacted ${compactionCount}x`
          : undefined;

      if (contextWindowUsed !== undefined && contextWindowSize) {
        const pct = Math.round((contextWindowUsed / contextWindowSize) * 100);
        const contextParts = [
          `Context: ${formatTokenCount(contextWindowUsed)}/${formatTokenCount(contextWindowSize)} (${pct}%)`,
          totalLabel ? TOKEN_USAGE_SCOPE_NOTE : null,
          totalLabel && isCacheInputSubset(data.harness)
            ? TOKEN_TOTAL_CACHE_NETTED_NOTE
            : null,
          totalLabel ? `Total: ${totalLabel}` : null,
          data.showCostEstimates === false || !cost
            ? null
            : `${formatCostLabel(cost.usd)} ${formatCostSourcePhrase([cost.source])}`,
          compactionLabel ?? null,
        ].filter((part): part is string => part !== null);
        parts.push(contextParts.join("  "));
      } else {
        const tokenParts = [
          tokenBreakdown || null,
          totalLabel && isCacheInputSubset(data.harness)
            ? TOKEN_TOTAL_CACHE_NETTED_NOTE
            : null,
          data.showCostEstimates === false || !cost
            ? null
            : `${formatCostLabel(cost.usd)} ${formatCostSourcePhrase([cost.source])}`,
          compactionLabel ?? null,
        ].filter((part): part is string => part !== null);
        if (tokenParts.length > 0) {
          parts.push(tokenParts.join("  "));
        } else if (totalLabel) {
          parts.push(`Total: ${totalLabel}`);
        }
      }
    }

    if (data.sessionId) {
      const harnessLabel = data.harness ? ` (${data.harness})` : "";
      parts.push(`Session${harnessLabel}: ${data.sessionId}`);
    }

    if (data.elapsed !== undefined) {
      parts.push(`${data.elapsed}s`);
    }

    if (parts.length > 0) {
      console.log();
      console.log(chalk.dim(parts.join(" | ")));
    }
  }
}

function formatDiagnosticSeverity(severity: string): string {
  return `[${severity}]`;
}
