import type { HookArtifact } from "./notifications/NotificationEventFactory";
import {
  PromptStep,
  ScriptRuntimeOutput,
  SubWorkflowOutput,
  type WorkflowStepType,
  assertNever,
  type FailureKind,
  type ScriptVerdict,
} from "../types/CtrlYokeTypes";
import { WorkflowContext } from "../types/WorkflowContextTypes";
import { TypedEmitter } from "../utils/TypedEmitter";
import {
  CliResult,
  UniversalCliOutput,
  CliEvent,
} from "../types/CliOutputTypes";
import { AgentExpander } from "../utils/AgentExpander";
import { SkillExpander } from "../utils/SkillExpander";
import { ContextExpander } from "../utils/ContextExpander";
import type {
  SkippedReference,
  SourceRuntimeCopy,
  SplitContext,
} from "../utils/ContextExpander";
import { Log } from "../utils/Log";
import { TempFileManager } from "../utils/TempFileManager";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import { ExternalRootsTrustStore } from "../config/ExternalRootsTrustStore";
import {
  getTrustedSourceDefinitionDir,
  resolveEffectiveAbsoluteReferences,
  type ResolverWorkspaceFolder,
} from "../platform/WorkspaceRootResolver";
import { stripAnsiCodes } from "../utils/TerminalOutputSanitizer";
import { SplitConfig } from "../utils/PromptFileSplitter";
import {
  operatorTakesNoValue,
  resolveVerdictDisplay,
} from "../utils/ScriptComparison";
import {
  COMPARE_SOURCES,
  DIFF_CHANGE_TYPES,
  STEP_TYPES,
  PriorContextItemType,
  PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS,
  PRIOR_CONTEXT_DETAILS,
  PRIOR_CONTEXT_ITEM_TYPES,
  PRIOR_CONTEXT_LIMITS,
  PRIOR_CONTEXT_TRUNCATION,
  USER_STEER_ATTRIBUTIONS,
  type TerminalEndReason,
} from "../types/DashboardConstants";
import type {
  PriorContextTranscriptEntry,
  PriorContextText,
} from "./PriorContextTranscript";
import { boundPriorContextText, utf8Bytes } from "./PriorContextTranscript";
import type { StepAttemptSummary } from "./StepAttemptSummary";
import { ctrlYokeDeniedToolNames } from "../types/ExecutionPropertyResolver";
import { scanCtrlYokeSlashTokens } from "../utils/CtrlYokeSlashTokens";
import {
  HARNESS_SHELL_ESCAPE_PREFIX,
  isHarnessShellEscape,
} from "../utils/HarnessShellEscape";
import type { CtrlYokeNotificationEvent } from "./notifications/NotificationEventFactory";
import type { ChildRunPath, RunAddress } from "../types/SubWorkflowTypes";
import {
  formatChildRunSelector,
  safeChildPathKey,
} from "../utils/ChildRunSelector";
import { hasNoChildRun } from "../utils/ChildRunIdentity";
import { HarnessAdapterUtils } from "./harness/shared/HarnessAdapterUtils";
import type { DisposableRegistry } from "./HostPorts";
import type { HeadlessControlTargetMessage } from "../types/WebviewMessageTypes";

/** Match a complete leading harness slash-command token. */
export const SLASH_COMMAND_TOKEN_PATTERN = /^\/[^\s]+(?=\s|$)/;

/** A single context item ready for XML serialization by insertPriorContext. */
export type PriorContextItem = {
  index: number;
  name?: string;
  /** The authored prompt. */
  prompt?: string;
  detail: PriorContextDetail;
  transcript?: PriorContextTranscriptEntry[];
  /** Legacy fallback for timeline records without structured events. */
  text?: string;
  filesChanged?: PriorContextFileChange[];
  /**
   * Set when the step ran more than once: `latest` is the attempt the
   * transcript comes from, `attempts` every other one. Summary detail keeps
   * only the attempt label on `<step>`.
   */
  earlierAttempts?: {
    count: number;
    /** Files the earlier attempts changed. */
    filesChanged: PriorContextFileChange[];
    attempts: StepAttemptSummary[];
    latest: StepAttemptSummary;
  };
  /** Discriminant set when the item originates from a finalStep/finalStep loop (not a queue prompt). */
  type?: PriorContextItemType;
  /** Budget chronology only: addressed items precede items from the current run. */
  importedRun?: boolean;
  /** Read from the parent workflow's run as it looked when this run launched (I9). */
  fromParent?: boolean;
  /** Structured script output. Present only for ScriptStep items; triggers script-specific XML rendering. */
  scriptOutput?: ScriptRuntimeOutput;
  stepKind: WorkflowStepType;
  /** Address of the run that contains this item; present only for nested items. */
  containingRun?: { workflowKey: string; runRef: string; child?: ChildRunPath };
  /**
   * Child run output. `childRun` is the run it launched (a child address under
   * the root run);
   * `children` are present only while that run's history is still available.
   */
  subWorkflow?: {
    output: SubWorkflowOutput;
    childRun?: RunAddress;
    children?: PriorContextItem[];
  };
  workflowPath?: string;
  /** The script step's pass/fail verdict, rendered as a `<verdict/>` element. */
  scriptVerdict?: ScriptVerdict;
  summaryPrompt?: PriorContextText;
  summaryResponse?: PriorContextText;
  summaryCommand?: PriorContextText;
  summaryScriptOutput?: PriorContextText;
};

const budgetOmittedXml = new WeakMap<PriorContextItem, string>();

export type { PriorContextDetail } from "../types/DashboardConstants";
import type { PriorContextDetail } from "../types/DashboardConstants";
import { getErrorMessage } from "../utils/ErrorUtils";

export interface PriorContextFileChange {
  path: string;
  operation:
    | typeof DIFF_CHANGE_TYPES.CREATED
    | typeof DIFF_CHANGE_TYPES.MODIFIED
    | typeof DIFF_CHANGE_TYPES.DELETED;
  added: number;
  removed: number;
}

/** Build the deterministic summary projection of a full prior-context item. */
function summarizePriorContextItem(item: PriorContextItem): PriorContextItem {
  if (item.detail !== PRIOR_CONTEXT_DETAILS.SUMMARY) return item;
  const summary: PriorContextItem = { ...item };
  const stepKind = item.stepKind;
  switch (stepKind) {
    case STEP_TYPES.WORKFLOW:
      if (item.subWorkflow?.children)
        summary.subWorkflow = {
          ...item.subWorkflow,
          children: item.subWorkflow.children.map(summarizePriorContextItem),
        };
      return summary;
    case STEP_TYPES.SCRIPT:
    case STEP_TYPES.PROMPT:
      break;
    default:
      return assertNever(stepKind, "summarizePriorContextItem");
  }
  if (item.prompt !== undefined) {
    summary.summaryPrompt = boundPriorContextText(
      item.prompt,
      PRIOR_CONTEXT_LIMITS.PROMPT_HEAD_BYTES,
      PRIOR_CONTEXT_TRUNCATION.HEAD
    );
    summary.prompt = summary.summaryPrompt.text;
  }
  if (item.scriptOutput) {
    summary.summaryCommand = boundPriorContextText(
      item.scriptOutput.command,
      PRIOR_CONTEXT_LIMITS.PROMPT_HEAD_BYTES,
      PRIOR_CONTEXT_TRUNCATION.HEAD
    );
    const combined = [item.scriptOutput.stdout, item.scriptOutput.stderr]
      .filter(Boolean)
      .join("\n");
    summary.summaryScriptOutput = boundPriorContextText(
      combined,
      PRIOR_CONTEXT_LIMITS.SCRIPT_OUTPUT_TAIL_BYTES,
      PRIOR_CONTEXT_TRUNCATION.TAIL
    );
    summary.scriptOutput = {
      ...item.scriptOutput,
      command: summary.summaryCommand.text,
      stdout: summary.summaryScriptOutput.text,
      stderr: "",
    };
  } else {
    const text = item.transcript
      ? item.transcript
          .filter(
            (
              entry
            ): entry is Extract<
              PriorContextTranscriptEntry,
              { kind: typeof PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TEXT }
            > => entry.kind === PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TEXT
          )
          .map((entry) => entry.text)
          .join("\n")
      : (item.text ?? "");
    summary.summaryResponse = boundPriorContextText(
      text,
      PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES,
      PRIOR_CONTEXT_TRUNCATION.TAIL
    );
    summary.transcript = [
      {
        kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TEXT,
        text: summary.summaryResponse.text,
      },
    ];
    summary.text = summary.summaryResponse.text;
  }
  return summary;
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * `<verdict/>` for a script step. When `expected` is absent the comparison
 * falls back to "exit code 0" whatever source was configured, so the element
 * states that rule rather than the unused configured one (see
 * `formatComparison`). A stdout/stderr `actual` is the whole trimmed stream,
 * already rendered in its own element, so it is not repeated here.
 */
function buildScriptVerdictXml(verdict: ScriptVerdict): string {
  const {
    compareSource,
    operator,
    expected,
    actual: resolvedActual,
  } = resolveVerdictDisplay(verdict);
  const actual =
    compareSource === COMPARE_SOURCES.EXIT_CODE &&
    !(
      verdict.expected === undefined &&
      !operatorTakesNoValue(verdict.operator) &&
      verdict.exitCode === undefined
    )
      ? resolvedActual
      : undefined;
  const reason = verdict.error?.replace(/\s+/g, " ").trim();
  const attributes: [string, string | undefined][] = [
    ["outcome", verdict.outcome],
    ["compareSource", compareSource],
    ["operator", operator],
    ["expected", expected],
    ["actual", actual],
    ["timedOut", verdict.timedOut ? "true" : undefined],
    ["reason", reason || undefined],
  ];
  const rendered = attributes
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([name, value]) => ` ${name}="${escapeXmlAttribute(value)}"`)
    .join("");
  return `<verdict${rendered}/>\n`;
}

/**
 * Carry the step's ctrlyoke denials into skill generation so a denied tool is
 * never documented. The executor builds the address half of this context; the
 * denial half is only known once properties are resolved for the step.
 */
function mcpToolSkillContextForPrompt(
  workflowContext: WorkflowContext | undefined
): WorkflowContext["mcpToolSkillContext"] {
  const context = workflowContext?.mcpToolSkillContext;
  if (!context || !workflowContext?.resolvedProperties) return context;
  return {
    ...context,
    deniedTools: ctrlYokeDeniedToolNames(workflowContext.resolvedProperties),
  };
}

/**
 * Categorized sections of a prompt — used for typed file splitting.
 * Each category is written to its own temp file so the harness (and Copilot's
 * auto-summarizer) can navigate the content without stripping the user prompt.
 */
export interface PromptSections {
  /** Expanded <skillInstructions> block, or null if no skills */
  skillContent: string | null;
  /** Expanded agent file content (without wrapper tags), or null if no agent */
  agentContent: string | null;
  /** Absolute paths for full-file @path refs — harness reads these directly */
  directFileRefs: string[];
  /** Resolved image files among directFileRefs. */
  imageFileRefs: string[];
  /** Source-only full-file refs copied into the execution checkout before launch. */
  sourceRuntimeCopies: SourceRuntimeCopy[];
  /** Source-runtime reference tokens read in place as excerpts. */
  sourceRuntimeReadReferences: string[];
  /** Embedded XML attachment blocks for selection/sym/git/dir content, or null */
  excerptContent: string | null;
  /**
   * The user prompt text, with @path/#selection:/#sym: reference tokens
   * sanitized (folder-name-prefixed paths resolved, provider-specific @
   * handling applied) via {@link ContextExpander.sanitizeReferences}.
   */
  userPromptText: string;
  /** References that could not be attached — see {@link SkippedReference}. */
  skippedReferences: SkippedReference[];
}

/**
 * Serialize a list of PriorContextItems into the <priorContext> XML block
 * that is injected into AI prompts.
 *
 * This is the single source of truth for the prior-context XML format.
 * Both live injection (HarnessIntegration) and the editor preview
 * (PriorContextPreviewBuilder) use this function, ensuring the preview
 * always matches what the AI actually receives.
 */
export function buildPriorContextXmlFromItems(
  contextItems: PriorContextItem[]
): string {
  const sortedItems = contextItems
    .map(summarizePriorContextItem)
    .sort((a, b) => a.index - b.index);
  const steps = applySummaryBudget(
    sortedItems.map((item) => ({ item, xml: renderPriorContextStep(item) }))
  ).join("\n");

  return `<priorContext>\n${steps}\n</priorContext>`;
}

/** The `<step>` element's attributes, shared by a rendered and an omitted step. */
function priorContextStepAttributes(item: PriorContextItem): string {
  const stepKind = item.stepKind;
  let stepTypeAttr = "";
  switch (stepKind) {
    case STEP_TYPES.PROMPT:
      break;
    case STEP_TYPES.SCRIPT:
    case STEP_TYPES.WORKFLOW:
      stepTypeAttr = ` type="${escapeXmlAttribute(stepKind)}"`;
      break;
    default:
      assertNever(stepKind, "priorContextStepAttributes");
  }
  const typeAttr = item.type
    ? ` type="${escapeXmlAttribute(item.type)}"`
    : stepTypeAttr;
  const nameAttr = item.name ? ` name="${escapeXmlAttribute(item.name)}"` : "";
  const detailAttr =
    item.detail === PRIOR_CONTEXT_DETAILS.SUMMARY
      ? ` detail="${PRIOR_CONTEXT_DETAILS.SUMMARY}"`
      : "";
  const parentAttr = item.fromParent ? ` parent="true"` : "";
  // A retried step's prompt and response come from different attempts, so
  // say which attempt the response is.
  const attemptAttr = item.earlierAttempts
    ? ` attempt="${item.earlierAttempts.latest.number}" attempts="${item.earlierAttempts.count + 1}"`
    : "";
  return `index="${item.index + 1}"${parentAttr}${typeAttr}${nameAttr}${detailAttr}${attemptAttr}`;
}

/**
 * Keep the summary steps of one prior-context block within
 * `SUMMARY_BUDGET_BYTES`. Over budget, the earliest summary steps are replaced
 * whole by an empty `<step … omitted="all" omittedBytes="…"/>` until the rest
 * fit. The latest summary step is always kept, and full-detail steps are
 * neither counted nor omitted: the author asked for them in full.
 *
 * Whole steps are dropped rather than every step trimmed evenly: each summary
 * is already bounded per step, and trimming further would cut the prompt head
 * and the closing text of every step, the parts a summary exists to keep.
 */
function applySummaryBudget(
  steps: { item: PriorContextItem; xml: string }[]
): string[] {
  const rendered = steps.map(({ xml }) => xml);
  const positions: {
    item: PriorContextItem;
    owner: PriorContextItem;
    replace(xml: string): void;
    xml: string;
  }[] = [];
  const collect = (
    item: PriorContextItem,
    owner: PriorContextItem,
    topPosition: number
  ) => {
    if (item.detail === PRIOR_CONTEXT_DETAILS.SUMMARY && !item.subWorkflow) {
      positions.push({
        item,
        owner,
        xml: renderPriorContextStep(item),
        replace: (xml) => {
          budgetOmittedXml.set(item, xml);
          if (steps[topPosition].item === item) rendered[topPosition] = xml;
        },
      });
    }
    for (const child of item.subWorkflow?.children ?? [])
      collect(child, owner, topPosition);
  };
  steps.forEach(({ item }, position) => collect(item, item, position));
  const summaryPositions = positions
    .map((_, index) => index)
    .sort((left, right) => {
      const a = positions[left].owner;
      const b = positions[right].owner;
      return (
        Number(a.importedRun !== true) - Number(b.importedRun !== true) ||
        Number(a.type === PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP) -
          Number(b.type === PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP) ||
        a.index - b.index ||
        left - right
      );
    });
  let total = summaryPositions.reduce(
    (sum, position) => sum + utf8Bytes(positions[position].xml),
    0
  );
  for (const position of summaryPositions.slice(0, -1)) {
    if (total <= PRIOR_CONTEXT_LIMITS.SUMMARY_BUDGET_BYTES) break;
    const bytes = utf8Bytes(positions[position].xml);
    const item = positions[position].item;
    const runHint = readOutputAttribute(item);
    const stub = `<step ${priorContextStepAttributes(item)}${runHint} omitted="${PRIOR_CONTEXT_TRUNCATION.OMITTED_ALL}" omittedBytes="${bytes}"/>`;
    positions[position].replace(stub);
    total -= bytes - utf8Bytes(stub);
  }
  return steps.map(({ item }, position) =>
    item.subWorkflow ? renderPriorContextStep(item) : rendered[position]
  );
}

/**
 * The `read_output` call that reads a child-run step back in full (D12c), or
 * undefined for a step of the parent's own run, whose markers stay bare.
 * `tail` asks for only the last N bytes, which is where a field cut from its
 * end (`omitted="end"`) lives.
 */
function readOutputCall(
  item: PriorContextItem,
  tail?: number,
  attempt?: number
): string | undefined {
  const attemptArgument = attempt === undefined ? "" : `, attempt: ${attempt}`;
  if (!item.containingRun) {
    // A step of the reader's own run needs no `run`; an earlier attempt is
    // still worth naming, except a final-step pass, which read_output can't read.
    return attempt !== undefined &&
      item.type !== PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP
      ? `read_output { indices: [${item.index}]${attemptArgument} }`
      : undefined;
  }
  const { workflowKey, runRef, child } = item.containingRun;
  const childArgument = child
    ? `, child: ${formatChildRunSelector(child)}`
    : "";
  const tailArgument = tail === undefined ? "" : `, tail: ${tail}`;
  return `read_output { run: { workflowKey: ${workflowKey}, runRef: ${runRef}${childArgument} }, indices: [${item.index}]${tailArgument}${attemptArgument} }`;
}

/** ` readOutput="…"` for a marker inside a child-run step, else nothing. */
function readOutputAttribute(item: PriorContextItem, tail?: number): string {
  const call = readOutputCall(item, tail);
  return call ? ` readOutput="${escapeXmlAttribute(call)}"` : "";
}

function renderPriorContextStep(item: PriorContextItem): string {
  const omittedXml = budgetOmittedXml.get(item);
  if (omittedXml) return omittedXml;
  const attributes = priorContextStepAttributes(item);
  // A script finalStep has a verdict but no scriptOutput, so this is
  // rendered in both arms below.
  const verdictSection = item.scriptVerdict
    ? buildScriptVerdictXml(item.scriptVerdict)
    : "";
  const earlierAttempts = renderEarlierAttempts(item);
  switch (item.stepKind) {
    case STEP_TYPES.WORKFLOW: {
      if (!item.subWorkflow) return `<step ${attributes}/>`;
      const output = item.subWorkflow.output;
      // A child is named by the root run plus its selector.
      const childRun = item.subWorkflow.childRun;
      const childPath =
        childRun?.child ?? (output.child ? [output.child] : undefined);
      const childSelector = childPath ? safeChildPathKey(childPath) : undefined;
      const invalidChild =
        childPath !== undefined && childSelector === undefined;
      const attrs = [
        ["workflow", item.workflowPath],
        ["workflowKey", childRun?.workflowKey],
        ["runRef", childRun?.runRef],
        ["child", childSelector],
        ["outcome", output.outcome.status],
      ]
        .filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
        .map(([name, value]) => ` ${name}="${escapeXmlAttribute(value)}"`)
        .join("");
      const worktree = output.worktree
        ? `<worktree${[
            ["mode", output.worktree.mode],
            ["branch", output.worktree.branchName],
            ["base", output.worktree.baseCommit],
            ["tip", output.worktree.finalBranchTip],
            [
              "filesChanged",
              output.worktree.changedFileCount === undefined
                ? undefined
                : String(output.worktree.changedFileCount),
            ],
          ]
            .filter(
              (entry): entry is [string, string] => entry[1] !== undefined
            )
            .map(([key, value]) => ` ${key}="${escapeXmlAttribute(value)}"`)
            .join("")}/>\n`
        : "";
      const merge = output.worktree?.mergeOutcome
        ? `<merge result="${escapeXmlAttribute(output.worktree.mergeOutcome)}">${(output.worktree.conflictFiles ?? []).map(escapeXmlAttribute).join("\n")}</merge>\n`
        : "";
      // A step that failed before any child run existed (D12a) has no
      // children to render and none to read: its failure message is its output.
      const children = invalidChild
        ? "<childRunUnavailable>Invalid child run selector</childRunUnavailable>"
        : hasNoChildRun(output)
          ? `<failure>${escapeXmlAttribute(output.outcome.failureMessage ?? "Sub-workflow failed before a child run existed")}</failure>`
          : (item.subWorkflow.children
              ?.map(renderPriorContextStep)
              .join("\n") ??
            // The child's history is gone or unreadable, so no read_output hint:
            // that call would fail against the same missing run.
            "<childRunUnavailable/>");
      return `<step ${attributes}${attrs}>\n${worktree}${merge}${children}\n</step>`;
    }
    case STEP_TYPES.SCRIPT: {
      if (item.scriptOutput) {
        const commandSection = `<command${item.summaryCommand ? omittedAttributes(item.summaryCommand, item) : ""}>\n${item.scriptOutput.command.trim()}\n</command>\n`;
        const stdoutSection = item.scriptOutput.stdout.trim()
          ? `<stdout${item.summaryScriptOutput ? omittedAttributes(item.summaryScriptOutput, item) : ""}>\n${stripAnsiCodes(item.scriptOutput.stdout.trim())}\n</stdout>\n`
          : "";
        const stderrSection = item.scriptOutput.stderr.trim()
          ? `<stderr>\n${stripAnsiCodes(item.scriptOutput.stderr.trim())}\n</stderr>\n`
          : "";
        const exitCodeSection =
          item.scriptOutput.exitCode !== undefined
            ? `<exitCode>${item.scriptOutput.exitCode}</exitCode>\n`
            : "";
        const filesChanged =
          item.detail === PRIOR_CONTEXT_DETAILS.SUMMARY
            ? `${renderFilesChanged(item.filesChanged)}\n`
            : "";
        return `<step ${attributes}>\n${commandSection}${stdoutSection}${stderrSection}${exitCodeSection}${verdictSection}${filesChanged}${earlierAttempts}</step>`;
      }
      break;
    }
    case STEP_TYPES.PROMPT:
      break;
    default:
      assertNever(item.stepKind, "renderPriorContextStep");
  }
  const promptSection = item.prompt
    ? `<prompt${item.summaryPrompt ? omittedAttributes(item.summaryPrompt, item) : ""}>\n${item.prompt.trim()}\n</prompt>\n`
    : "";
  // What the attempt behind the response was sent, when that was a retry
  // prompt rather than the step's own.
  const latestAttempt = item.earlierAttempts?.latest;
  const attemptPromptSection =
    item.detail !== PRIOR_CONTEXT_DETAILS.SUMMARY &&
    latestAttempt?.prompt &&
    latestAttempt.prompt.trim() !== (item.prompt ?? "").trim()
      ? `<attemptPrompt attempt="${latestAttempt.number}">\n${latestAttempt.prompt.trim()}\n</attemptPrompt>\n`
      : "";
  const transcript = item.transcript
    ? item.transcript
        .map((entry) => renderPriorContextEntry(entry, item))
        .join("\n")
    : item.text !== undefined
      ? item.text.trim()
      : "";
  const filesChanged = item.filesChanged
    ? item.detail === PRIOR_CONTEXT_DETAILS.SUMMARY
      ? renderFilesChanged(item.filesChanged)
      : ""
    : "";
  const responseSection = `<response${item.summaryResponse ? omittedAttributes(item.summaryResponse, item) : ""}>\n${transcript}\n</response>\n`;
  return `<step ${attributes}>\n${promptSection}${attemptPromptSection}${responseSection}${filesChanged}${verdictSection}${earlierAttempts}</step>`;
}

/**
 * A retried step's other attempts, in full detail only: each one's start
 * reason, outcome, end-condition verdict and the end of its reply, plus the
 * `read_output` call that returns it whole.
 */
function renderEarlierAttempts(item: PriorContextItem): string {
  const earlier = item.earlierAttempts;
  if (!earlier || item.detail === PRIOR_CONTEXT_DETAILS.SUMMARY) return "";
  const filesChanged = earlier.filesChanged.length
    ? `${renderFilesChanged(earlier.filesChanged)}\n`
    : "";
  const attempts = earlier.attempts
    .map((attempt) => {
      const readOutput = readOutputCall(item, undefined, attempt.number);
      const attrs = [
        ["number", String(attempt.number)],
        ["startReason", attempt.startReason],
        ["state", attempt.terminalState],
        ["endCondition", attempt.endCondition?.outcome],
        ["readOutput", readOutput],
      ]
        .filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
        .map(([name, value]) => ` ${name}="${escapeXmlAttribute(value)}"`)
        .join("");
      const conditionOutput = attempt.endCondition?.output
        ? `<endConditionOutput${omittedAttributes(attempt.endCondition.output)}>\n${stripAnsiCodes(attempt.endCondition.output.text)}\n</endConditionOutput>\n`
        : "";
      const responseTail = attempt.responseTail.text
        ? `<responseTail${omittedAttributes(attempt.responseTail)}>\n${attempt.responseTail.text}\n</responseTail>\n`
        : "";
      return `<attempt${attrs}>\n${conditionOutput}${responseTail}</attempt>`;
    })
    .join("\n");
  return `<earlierAttempts count="${earlier.count}">\n${filesChanged}${attempts}\n</earlierAttempts>\n`;
}

function renderFilesChanged(
  changes: PriorContextFileChange[] | undefined
): string {
  if (!changes?.length) return "<filesChanged/>";
  const lines = changes.map(({ path, operation, added, removed }) => {
    if (operation === DIFF_CHANGE_TYPES.DELETED) return `Removed ${path}`;
    // A file created in this step has no prior lines: its size is net added.
    if (operation === DIFF_CHANGE_TYPES.CREATED)
      return `Added ${path} +${Math.max(0, added - removed)}`;
    return `Edited ${path} +${added} -${removed}`;
  });
  return `<filesChanged>\n${lines.join("\n")}\n</filesChanged>`;
}

/**
 * A field's truncation marker. Inside a child-run step it also names the
 * `read_output` call for the rest (D12c); a field cut from its end names the
 * omitted tail's size.
 */
function omittedAttributes(
  value: PriorContextText,
  owner?: PriorContextItem
): string {
  if (!value.omitted) return "";
  const omittedBytes = value.omittedBytes ?? 0;
  const hint = owner
    ? readOutputAttribute(
        owner,
        value.omitted === PRIOR_CONTEXT_TRUNCATION.OMITTED_END
          ? omittedBytes
          : undefined
      )
    : "";
  return ` omitted="${value.omitted}" omittedBytes="${omittedBytes}"${hint}`;
}

function failedAttribute(entry: { failed?: true }): string {
  return entry.failed ? ' failed="true"' : "";
}

function renderPriorContextEntry(
  entry: PriorContextTranscriptEntry,
  owner?: PriorContextItem
): string {
  const failed = failedAttribute(entry);
  switch (entry.kind) {
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TEXT:
      return entry.text;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.THINKING:
      return `<thinking${failed}>\n${entry.text}\n</thinking>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.EDIT: {
      const diff = entry.diff ? `\n\`\`\`diff\n${entry.diff.text}\n\`\`\`` : "";
      const omitted = entry.diff ? omittedAttributes(entry.diff, owner) : "";
      return `<edit path="${escapeXmlAttribute(entry.path)}" added="${entry.added}" removed="${entry.removed}"${failed}${omitted}>${diff}\n</edit>`;
    }
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.CREATE:
      return `<create path="${escapeXmlAttribute(entry.path)}" added="${entry.added}"${failed}${omittedAttributes(entry.diff, owner)}>\n\`\`\`diff\n${entry.diff.text}\n\`\`\`\n</create>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.DELETE:
      return `<delete path="${escapeXmlAttribute(entry.path)}"${failed}/>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.COMMAND:
      return `<command${entry.exitCode === undefined ? "" : ` exitCode="${entry.exitCode}"`}${failed}>\n${entry.command}\n<output${omittedAttributes(entry.output, owner)}>\n${entry.output.text}\n</output>\n</command>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.READ:
      return `<read path="${escapeXmlAttribute(entry.path)}"${entry.lineStart === undefined ? "" : ` lines="${entry.lineStart}-${entry.lineEnd ?? entry.lineStart}"`}${failed}/>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TOOL:
      return `<tool name="${escapeXmlAttribute(entry.name)}"${failed}>\n<arguments${omittedAttributes(entry.arguments, owner)}>\n${entry.arguments.text}\n</arguments>\n<output${omittedAttributes(entry.result, owner)}>\n${entry.result.text}\n</output>\n</tool>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.SEARCH:
      return `<search query="${escapeXmlAttribute(entry.query)}"${entry.url ? ` url="${escapeXmlAttribute(entry.url)}"` : ""}${failed}>\n${entry.output ? `<output${omittedAttributes(entry.output, owner)}>\n${entry.output.text}\n</output>\n` : ""}${entry.results.map((result) => `${result.title ?? ""} ${result.url ?? ""}`.trim()).join("\n")}\n</search>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.QUESTION:
      return `<question${failed}>\n${JSON.stringify({ questions: entry.questions, declined: entry.declined })}\n</question>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.USER_STEER:
      return entry.attribution === USER_STEER_ATTRIBUTIONS.SYSTEM
        ? `<systemMessage${failed}>\n${entry.text}\n</systemMessage>`
        : `<userSteer${failed}>\n${entry.text}\n</userSteer>`;
    case PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TERMINAL_OUTPUT:
      return `<terminalOutput reason="${escapeXmlAttribute(entry.reason)}">\n${entry.text}\n</terminalOutput>`;
  }
}

/**
 * Harness initialization status
 */
export enum HarnessStatus {
  Initializing = "initializing",
  Ready = "ready",
  Unavailable = "unavailable",
}

export interface WorkflowArtifactCleanupResult {
  cleaned: boolean;
  failures: string[];
}

/**
 * Base class for Harness integrations
 *
 * Provides common functionality and defines the contract that all
 * Harness integration strategies must implement.
 */
export abstract class HarnessIntegration {
  /** Maximum character length for prompts passed directly on the command line. */
  private static readonly MAX_SIMPLE_PROMPT_LENGTH = 3000;
  /**
   * Characters safe to pass directly as a single CLI argument without falling back
   * to temp-file prompt assembly.
   *
   * The runtime launch path now uses argv-based process spawning instead of shell
   * command strings, but we still keep this fast-path conservative so large or
   * syntax-heavy prompts naturally flow into the file-based path.
   */
  private static readonly SAFE_CHARS_PATTERN =
    /^[a-zA-Z0-9\s.,!?:;\-_()@#/\\~]*$/;

  protected isAvailable: boolean = false;
  protected workflowStep: number = 0;
  protected totalSteps: number = 0;
  protected isCancelling: boolean = false;
  protected lastFailureReason: string | null = null;
  /** Authored workflow definition used as the base for workflow-relative refs. */
  protected sourceDefinitionPath?: string;

  // Event emitters for status and response completion
  protected statusChangeEmitter = new TypedEmitter<HarnessStatus>();
  public readonly onDidChangeStatus = this.statusChangeEmitter.event;

  protected responseCompleteEmitter = new TypedEmitter<undefined>();
  public readonly onResponseComplete = this.responseCompleteEmitter.event;

  /** Await host-owned child cleanup when a Node host is shutting down. */
  async waitForProcessShutdown(): Promise<void> {}

  /**
   * When true, this harness emits pre-formatted plain text rather than markdown.
   * The UI skips the Streamdown pipeline to avoid double-rendering artifacts.
   * Override in subclasses (CliIntegration reads from provider config).
   */
  get rawTextOutput(): boolean {
    return false;
  }

  // Event emitter for streaming response chunks (plain text - for plain-text harnesses like Copilot CLI)
  protected streamingChunkEmitter = new TypedEmitter<string>();
  public readonly onStreamingChunk = this.streamingChunkEmitter.event;

  // Event emitter for structured streaming events (for Claude/Codex CLI)
  protected streamingEventsEmitter = new TypedEmitter<CliEvent[]>();
  public readonly onStreamingEvents = this.streamingEventsEmitter.event;

  protected readonly headlessControlTargetEmitter =
    new TypedEmitter<HeadlessControlTargetMessage>();
  public readonly onHeadlessControlTarget =
    this.headlessControlTargetEmitter.event;

  // Event emitter for live context window updates (fires during streaming as events arrive)
  protected contextWindowUpdateEmitter = new TypedEmitter<{
    used: number;
    size: number;
  }>();
  public readonly onContextWindowUpdate = this.contextWindowUpdateEmitter.event;

  // Event emitter for prompt ready (fires when prompt is built but before execution)
  protected promptReadyEmitter = new TypedEmitter<{
    fullPrompt: string;
    cliCommand?: string;
    cliCommandSentToRunningTerminal?: boolean;
  }>();
  public readonly onPromptReady = this.promptReadyEmitter.event;

  // Event emitter for hook notification events (fired by HookEventMonitor during execution)
  protected notificationEventEmitter =
    new TypedEmitter<CtrlYokeNotificationEvent>();
  public readonly onNotificationEvent = this.notificationEventEmitter.event;
  protected hookArtifactEmitter = new TypedEmitter<HookArtifact>();
  public readonly onHookArtifact = this.hookArtifactEmitter.event;

  /**
   * Event emitter for session activity observed *after* a prompt's per-prompt
   * monitor has already resolved — a harness auto-resuming a backgrounded task,
   * or a human typing directly into the live TUI. Fired by `SessionActivityWatcher`
   * (via `CliIntegration`); no-op source for non-PTY harnesses. Display-only:
   * consumers append to existing output/history, never mutate workflow state.
   */
  protected sessionActivityResumedEmitter = new TypedEmitter<{
    events: CliEvent[];
  }>();
  public readonly onSessionActivityResumed =
    this.sessionActivityResumedEmitter.event;

  /** Stable transport session identity used for post-completion attribution. */
  getActivitySessionId(): string | undefined {
    return undefined;
  }

  /** Stable transport identity for a currently open headless control channel. */
  getHeadlessControlSessionId(): string | undefined {
    return undefined;
  }

  /** The open headless steer target, replayed to dashboards that (re)connect. */
  getOpenHeadlessControlTarget(): HeadlessControlTargetMessage | undefined {
    return undefined;
  }

  /**
   * True when this integration still holds a live harness process that owns the
   * given *AI* session (not the PTY session id `getActivitySessionId` reports).
   *
   * Asked of every other integration in the workflow before a dispatch resumes
   * that session: harnesses reject or corrupt `--resume` against a session another
   * process still has open, including an idle terminal-reuse TUI left running for a
   * later step. Default false — only PTY-backed integrations can hold one.
   */
  ownsLiveAiSession(_aiSessionId: string): boolean {
    return false;
  }

  /**
   * Gracefully terminate the live process owning `aiSessionId` so another
   * dispatch can take the session over, returning the transport session id that
   * was retired so the caller can retire its terminal view too.
   *
   * Default no-op. See {@link ownsLiveAiSession}.
   */
  async releaseLiveAiSession(
    _aiSessionId: string
  ): Promise<string | undefined> {
    return undefined;
  }

  constructor(
    disposableRegistry: DisposableRegistry | undefined,
    registerWithContext: boolean = true
  ) {
    // Detector singletons register with the host registry for deactivation cleanup.
    // Execution integrations (per-run, short-lived) skip registration and are disposed
    // manually in startWorkflowExecution's finally block to avoid leaking into subscriptions.
    if (disposableRegistry && registerWithContext) {
      disposableRegistry.add(this.statusChangeEmitter);
      disposableRegistry.add(this.responseCompleteEmitter);
      disposableRegistry.add(this.streamingChunkEmitter);
      disposableRegistry.add(this.streamingEventsEmitter);
      disposableRegistry.add(this.headlessControlTargetEmitter);
      disposableRegistry.add(this.contextWindowUpdateEmitter);
      disposableRegistry.add(this.promptReadyEmitter);
      disposableRegistry.add(this.notificationEventEmitter);
      disposableRegistry.add(this.sessionActivityResumedEmitter);
    }
  }

  /**
   * Dispose all event emitters owned by this integration.
   * Called by the host's disposable registry for detector singletons.
   * Called manually for execution integrations after each workflow run.
   */
  dispose(): void {
    this.statusChangeEmitter.dispose();
    this.responseCompleteEmitter.dispose();
    this.streamingChunkEmitter.dispose();
    this.streamingEventsEmitter.dispose();
    this.headlessControlTargetEmitter.dispose();
    this.contextWindowUpdateEmitter.dispose();
    this.promptReadyEmitter.dispose();
    this.notificationEventEmitter.dispose();
    this.hookArtifactEmitter.dispose();
    this.sessionActivityResumedEmitter.dispose();
  }

  /**
   * Gracefully terminate the underlying process before disposal.
   * For PTY-based harnesses (CliIntegration), sends Ctrl+C and waits before killing
   * so the CLI can clean up. No-op for all other harnesses.
   *
   * Call this before dispose() when the user explicitly restarts from beginning,
   * so the previous run's process exits cleanly rather than being hard-killed.
   */
  closeTerminalGracefully(_reason: TerminalEndReason): void {
    // no-op for non-PTY harnesses
  }

  /**
   * Returns true if this integration can be reused for the next run without disposing
   * and recreating it. True when terminal reuse is configured and the underlying PTY
   * session is still alive with a known running-terminal context.
   *
   * Overridden by CliIntegration; all other harnesses return false (default).
   */
  canReuseRunningTerminal(): boolean {
    return false;
  }

  /** Prevent the next prompt from typing into a TUI view left open by a native command. */
  markInteractiveContextNotReusable(): void {}

  /**
   * Returns true if this integration should be kept alive across workflow
   * runs so its own session-activity watcher can keep tailing for
   * post-completion follow-ups (a harness auto-resuming a backgrounded task,
   * or a human typing directly into a still-open chat) rather than being
   * disposed the moment a run ends.
   *
   * Distinct from `canReuseRunningTerminal()`, which is specifically about resuming
   * a live PTY session for the *next prompt's* terminal-reuse dispatch — this is
   * about keeping a non-PTY integration's own long-lived watcher alive.
   *
   * Default: false. Overridden by non-PTY harness integrations that need a
   * post-completion session-activity watcher to keep running.
   */
  shouldPersistForSessionActivity(): boolean {
    return false;
  }

  /**
   * Reset per-run mutable state so the integration can be handed to a new workflow
   * execution without side-effects from the previous run.
   * Called by WorkflowInstance when reusing a live integration via liveReusableIntegration.
   */
  resetForNewRun(): void {
    this.isCancelling = false;
    this.lastFailureReason = null;
  }

  /**
   * Register a one-shot callback that fires when the PTY session underlying this
   * integration exits (user killed the terminal, process crashed, etc.).
   * The callback is responsible for disposing the integration and clearing the
   * WorkflowInstance.liveReusableIntegration reference.
   *
   * Default: no-op for non-PTY harnesses. Overridden by CliIntegration.
   */
  onPtySessionEnded(_callback: () => void): void {
    // no-op for non-PTY integrations
  }

  /**
   * Returns true when workflow artifacts must remain installed while this
   * integration is retained for reuse. Most harnesses load their hooks when
   * the process starts, so their workspace artifacts can be cleaned as soon as
   * execution completes. Harnesses that re-read hook configuration for an
   * sent turn override this and defer cleanup until the integration exits.
   */
  shouldRetainWorkflowArtifactsForReuse(): boolean {
    return false;
  }

  /** Identity of the execution workspace this integration is bound to. */
  getExecutionWorkspaceIdentity(): string | undefined {
    return this.getExecutionWorkspaceRoot();
  }

  /** Public execution-root view for lifecycle cleanup and diagnostics. */
  getExecutionRoot(): string | undefined {
    return this.getExecutionWorkspaceRoot();
  }

  /**
   * Clean up workflow-scoped artifacts created during execution (e.g. MCP config files).
   *
   * Called from WorkflowInstance after execution completes, or when a retained
   * integration is retired if shouldRetainWorkflowArtifactsForReuse() opts into
   * deferred cleanup. Default is a no-op; CliIntegration delegates to
   * provider-owned artifact cleanup.
   *
   * @param workingFilePath The working file path for this workflow run
   * @param workspaceRoot Workspace root directory
   */
  async cleanupWorkflowArtifacts(
    _workingFilePath: string | undefined,
    _workspaceRoot: string
  ): Promise<void> {
    // no-op by default
  }

  /**
   * Strict terminal cleanup used by managed worktrees. The legacy cleanup
   * method intentionally remains best-effort for retained/native sessions;
   * managed settlement needs an explicit proof barrier before it commits.
   */
  async cleanupWorkflowArtifactsStrict(
    workingFilePath: string | undefined,
    workspaceRoot: string
  ): Promise<WorkflowArtifactCleanupResult> {
    try {
      await this.cleanupWorkflowArtifacts(workingFilePath, workspaceRoot);
      return { cleaned: true, failures: [] };
    } catch (error) {
      return {
        cleaned: false,
        failures: [getErrorMessage(error)],
      };
    }
  }

  /**
   * Mark this integration as ready without running initialize().
   * Called by IntegrationFactory.createForExecution() on per-run execution integrations:
   * the detector singleton has already confirmed harness availability, so we skip the
   * PATH/version check and go straight to Ready.
   * Subclasses that track additional initialization state (e.g. CliIntegration)
   * should override this to also update their local status field.
   */
  markAsReady(): void {
    this.isAvailable = true;
  }

  /**
   * Set the workflow display name (used for terminal tab naming in CLI integrations).
   * Default is a no-op; CliIntegration overrides with the real implementation.
   */
  setWorkflowName(_name: string | undefined): void {
    // no-op in base class; CliIntegration overrides
  }

  /** Set the authored workflow path used by inline reference expansion. */
  setSourceDefinitionPath(sourceDefinitionPath: string | undefined): void {
    this.sourceDefinitionPath = sourceDefinitionPath;
  }

  /**
   * Initialize the Harness integration
   * Must be implemented by subclasses
   */
  abstract initialize(): Promise<void>;

  /**
   * Send a prompt to the Harness integration
   * Must be implemented by subclasses
   * @param prompt The prompt item to send
   * @param needsCompletionDetection If true, set up completion detection mechanisms (default: true)
   * @param workflowContext Optional workflow context for dynamic queue instructions, temp file naming, and session resolution
   * @returns True if prompt was sent successfully
   */
  abstract sendPrompt(
    prompt: PromptStep,
    needsCompletionDetection?: boolean,
    workflowContext?: WorkflowContext
  ): Promise<boolean>;

  /**
   * Send a fully prepared steer message to the named live transport session.
   */
  async sendSteerMessage(_text: string, _sessionId?: string): Promise<boolean> {
    return false;
  }

  /** Interrupt the named headless turn without terminating its process. */
  async interruptHeadlessTurn(_sessionId?: string): Promise<boolean> {
    return false;
  }

  /**
   * Get the current status of the integration
   * Must be implemented by subclasses
   */
  abstract getStatus(): {
    available: boolean;
    message: string;
    strategy: string;
  };

  /**
   * Check if the integration is available
   * Must be implemented by subclasses
   */
  abstract isIntegrationAvailable(): boolean;

  /**
   * Get integration mode (e.g., "copilot-cli", "claude-cli", "chat")
   * Used to customize dynamic queue instructions for each integration type
   * Must be implemented by subclasses
   */
  abstract getIntegrationMode(): string;

  /**
   * Build prompt sections from prompt item, separating content by category.
   *
   * Returns each category separately so callers can write them to typed files:
   *   agent instructions → <name>-<step>-<planId>.agent.md
   *   skills             → <name>-<step>-<planId>.skills.md
   *   direct file refs   → @path inline in instruction string (harness auto-reads)
   *   excerpts           → <name>-<step>-<planId>.excerpts.md
   *   user prompt        → <name>-<step>-<planId>.prompt.md
   *
   * @param prompt The prompt item to build sections for
   * @param resolvedAgent Optional resolved agent name
   * @param resolvedSkills Optional resolved skill names
   * @returns Categorized prompt sections
   */
  /**
   * Whether file references in the prompt render as absolute paths: in a
   * multi-root workspace, with `ui.useAbsolutePathReferences`, or for a
   * harness that cannot resolve relative ones.
   */
  protected getEffectiveAbsoluteReferences(): boolean {
    return resolveEffectiveAbsoluteReferences(
      ConfigurationUtils.shouldUseAbsolutePathReferences() ||
        this.requiresAbsoluteFileReferences(),
      this.getExecutionWorkspaceRoots().length > 1
    );
  }

  /** True when this harness must always be given absolute file references. */
  protected requiresAbsoluteFileReferences(): boolean {
    return false;
  }

  protected async buildPromptSections(
    prompt: PromptStep,
    resolvedAgent?: string,
    resolvedSkills?: string[],
    workflowContext?: WorkflowContext
  ): Promise<PromptSections> {
    const rawPromptText = prompt.prompt.trim();
    let userPromptText = rawPromptText;
    const workspaceRoot = this.getExecutionWorkspaceRoot();

    // Expand context into direct file refs + excerpt blocks (split, not merged)
    let splitContext: SplitContext = {
      directFileRefs: [],
      imageFileRefs: [],
      sourceRuntimeCopies: [],
      sourceRuntimeReadReferences: [],
      excerptBlocks: "",
      skippedReferences: [],
    };
    if (workspaceRoot) {
      try {
        const effectiveAbsolute = this.getEffectiveAbsoluteReferences();
        const expander = new ContextExpander({
          workspaceRoot,
          additionalTrustedRoots: [
            ...this.getExecutionWorkspaceRoots(),
            ...this.getApprovedExternalRoots(workflowContext),
          ],
          namedRoots: this.getExecutionNamedWorkspaceRoots(),
          effectiveAbsolute,
          sourceDefinitionDir: this.getSourceDefinitionDir(workflowContext),
          allowWorkflowRelativeReferences:
            this.allowsWorkflowRelativeReferences(),
          sourceCheckoutRoot: this.getExecutionSourceCheckoutRoot(),
        });
        splitContext = await expander.expandContextSplit(rawPromptText);
        // Rewrite folder-name-prefixed refs to their resolved form inline,
        // for consumers (simple-prompt fast path, prompts sent to a running terminal) that
        // send userPromptText verbatim instead of going through splitContext.
        userPromptText = await expander.sanitizeReferences(
          rawPromptText,
          (quotedPath) => this.formatInlineFileReference(quotedPath)
        );
      } catch (error) {
        Log.error("[HarnessIntegration] Error in expandContextSplit:", error);
      }
    }

    const skillContent = resolvedSkills?.length
      ? await this.expandSkillBlock(
          resolvedSkills,
          workspaceRoot,
          this.getExecutionCheckoutRoot(),
          mcpToolSkillContextForPrompt(workflowContext)
        )
      : null;

    const agentContent = resolvedAgent
      ? await this.expandAgentBlock(resolvedAgent, workspaceRoot)
      : null;

    return {
      skillContent,
      agentContent,
      directFileRefs: splitContext.directFileRefs,
      imageFileRefs: splitContext.imageFileRefs,
      sourceRuntimeCopies: splitContext.sourceRuntimeCopies,
      sourceRuntimeReadReferences: splitContext.sourceRuntimeReadReferences,
      excerptContent: splitContext.excerptBlocks || null,
      userPromptText,
      skippedReferences: splitContext.skippedReferences,
    };
  }

  /**
   * Format categorized file references into a structured instruction string.
   *
   * Single source of truth for CLI harness execution.
   *
   * Format (absent categories omitted):
   *   Following these agent instructions <agentRefs>,
   *   using these secrets <secretRefs>,
   *   using these available skills <skillRefs>,
   *   using these file references <directRefs>,
   *   with this prior conversation context <contextRefs>,
   *   and these attachment excerpts <excerptRefs>,
   *   follow the instructions in <promptRefs>
   *
   * When only a prompt exists: "Follow instructions in <promptRefs> "
   *
   * The excerpt prefix is "using" when it is the first clause, "and" otherwise.
   *
   * @param joinSeparator Separator between clauses; callers choose the separator
   * appropriate for their transport.
   */
  protected static formatCategorizedInstruction(
    agentRefs: string[],
    skillRefs: string[],
    directRefs: string[],
    contextRefs: string[],
    excerptRefs: string[],
    promptRefs: string[],
    joinSeparator = ",\n",
    secretRefs: string[] = []
  ): string {
    const formatRefs = (refs: string[]) =>
      refs
        .map((ref) => {
          if (!ref.includes(HARNESS_SHELL_ESCAPE_PREFIX)) {
            return ref;
          }
          if (ref.startsWith("@")) {
            const pathRef = ref.slice(1);
            return pathRef.startsWith('"') && pathRef.endsWith('"')
              ? ref
              : `@"${pathRef}"`;
          }
          return ref.startsWith('"') && ref.endsWith('"') ? ref : `"${ref}"`;
        })
        .join(", ");

    const clauses: string[] = [];

    if (agentRefs.length > 0) {
      clauses.push(
        `Following these agent instructions ${formatRefs(agentRefs)}`
      );
    }
    if (secretRefs.length > 0) {
      clauses.push(`using these secrets ${formatRefs(secretRefs)}`);
    }
    if (skillRefs.length > 0) {
      clauses.push(`using these available skills ${formatRefs(skillRefs)}`);
    }
    if (directRefs.length > 0) {
      clauses.push(`using these file references ${formatRefs(directRefs)}`);
    }
    if (contextRefs.length > 0) {
      clauses.push(
        `with this prior conversation context ${formatRefs(contextRefs)}`
      );
    }
    if (excerptRefs.length > 0) {
      const excerptPrefix = clauses.length === 0 ? "using" : "and";
      clauses.push(
        `${excerptPrefix} these attachment excerpts ${formatRefs(excerptRefs)}`
      );
    }

    const followClause = promptRefs.length
      ? `follow the instructions in ${formatRefs(promptRefs)}`
      : "";

    if (clauses.length === 0) {
      return followClause
        ? `Follow instructions in ${formatRefs(promptRefs)} `
        : "";
    }

    return (
      clauses.join(joinSeparator) +
      (followClause ? `${joinSeparator}${followClause} ` : "")
    );
  }

  /**
   * Expand a block of content, logging success or warning on failure.
   * Returns the content string, or null if nothing resolved.
   */
  private async expandBlockContent(
    expander: () => Promise<string | null>,
    successMsg: string,
    warnMsg: string
  ): Promise<string | null> {
    const content = await expander();
    if (content) {
      Log.debug(successMsg);
    } else {
      Log.warn(warnMsg);
    }
    return content;
  }

  /**
   * Expand skill names to a <skillInstructions> block.
   * Returns null if no skills are provided or none resolve.
   */
  protected async expandSkillBlock(
    resolvedSkills: string[],
    workspaceRoot: string | undefined,
    executionCheckoutRoot: string | undefined,
    runContext?: WorkflowContext["mcpToolSkillContext"]
  ): Promise<string | null> {
    return this.expandBlockContent(
      () =>
        // Live execution expands the run address into the generated skill.
        // Export omits this argument so its snapshot intentionally keeps placeholders.
        SkillExpander.expandSkills(
          resolvedSkills,
          workspaceRoot,
          executionCheckoutRoot,
          runContext
        ),
      `🎯 Skills [${resolvedSkills.join(", ")}] instructions added to prompt`,
      `⚠️ No skills resolved from [${resolvedSkills.join(", ")}], continuing without skills`
    );
  }

  /**
   * Expand an agent name to its file content for use in <agentInstructions>.
   * Returns null if the agent is not found.
   */
  private async expandAgentBlock(
    resolvedAgent: string,
    workspaceRoot: string | undefined
  ): Promise<string | null> {
    return this.expandBlockContent(
      () => AgentExpander.expandAgent(resolvedAgent, workspaceRoot),
      `🤖 Agent "${resolvedAgent}" instructions added to prompt`,
      `⚠️ Agent "${resolvedAgent}" not found, continuing without agent`
    );
  }

  protected buildPriorContextXmlFromItems(
    contextItems: PriorContextItem[]
  ): string {
    return buildPriorContextXmlFromItems(contextItems);
  }

  /**
   * Return the SplitConfig to use when creating temp prompt files.
   * Override in subclasses to apply harness-specific limits.
   * Default returns undefined (PromptFileSplitter uses its built-in defaults).
   */
  protected getTempFileSplitConfig(): SplitConfig | undefined {
    return undefined;
  }

  /**
   * Delete temp prompt files created during execution.
   * No-op if the array is empty, no workspace root is available, or
   * execution.autoDeleteTempFiles is false (user wants to inspect files).
   */
  protected async deleteTempFiles(tempFilePaths: string[]): Promise<void> {
    if (tempFilePaths.length === 0) {
      return;
    }
    if (!ConfigurationUtils.shouldAutoDeleteTempFiles()) {
      Log.debug(
        `[HarnessIntegration] Keeping ${tempFilePaths.length} temp file(s) (autoDeleteTempFiles=false)`
      );
      return;
    }
    const workspaceRoot = this.getExecutionWorkspaceRoot();
    if (!workspaceRoot) {
      return;
    }
    const tempMgr = new TempFileManager(workspaceRoot);
    await tempMgr.deleteFiles(tempFilePaths);
  }

  /**
   * Extract the leading slash command from user prompt text.
   *
   * Returns the slash command token (e.g., "/handoff") if the text starts with
   * one, or null if no leading slash command is present.
   *
   * A slash command is the first non-whitespace token, including namespaced
   * and hyphenated command names such as "/plugin:run-tests".
   */
  protected extractLeadingSlashCommand(text: string): string | null {
    const leadingCtrlYokeToken = scanCtrlYokeSlashTokens(text)[0];
    if (leadingCtrlYokeToken?.index === 0) {
      return null;
    }
    const match = text.match(SLASH_COMMAND_TOKEN_PATTERN);
    return match ? match[0] : null;
  }

  /**
   * Check if a prompt is simple enough to pass directly without a temp file.
   *
   * Simple prompts must be:
   * - Short length (≤300 characters)
   * - No shell-dangerous characters (quotes, backslashes, newlines, metacharacters, etc.)
   *
   * **CLI behavior:** We still keep this fast path conservative even though runtime
   * execution now uses argv-based spawning rather than shell command strings. Complex
   * prompts are better handled through temp files so the harness receives the exact
   * structured content without relying on large inline arguments.
   *
   * For chat harnesses the same check applies as a fast-path gate: if it passes,
   * the prompt is short and clean enough to type inline, skipping temp file I/O.
   *
   * @param promptText The prompt text
   * @returns true if prompt can be passed directly
   */
  protected isSimplePrompt(promptText: string): boolean {
    if (isHarnessShellEscape(promptText)) {
      Log.debug(
        "[HarnessIntegration] Prompt starts with a harness shell escape, using file-based passing"
      );
      return false;
    }

    if (promptText.length > HarnessIntegration.MAX_SIMPLE_PROMPT_LENGTH) {
      return false;
    }

    if (promptText.startsWith("-")) {
      Log.debug(
        "[HarnessIntegration] Prompt starts with a dash, using file-based passing"
      );
      return false;
    }

    // Only allow: letters, numbers, spaces, and basic safe punctuation.
    // If anything else exists, use file-based passing.
    if (!HarnessIntegration.SAFE_CHARS_PATTERN.test(promptText)) {
      Log.debug(
        "[HarnessIntegration] Prompt contains special characters, using file-based passing for safety"
      );
      return false;
    }

    if (/[\n\r\t]/.test(promptText)) {
      Log.debug(
        "[HarnessIntegration] Prompt contains newlines/tabs, using file-based passing"
      );
      return false;
    }

    return true;
  }

  /**
   * Check if a prompt is safe to send directly to a running TUI via PTY stdin.
   *
   * Terminal reuse writes text to the PTY's stdin directly — no shell spawning, no
   * CreateProcess, no argument parsing. The only characters that must be excluded
   * are ASCII control codes that could disrupt the TUI or trigger input submission:
   *
   *   - `\x00–\x1f` — NUL, TAB (`\t`), LF (`\n`), CR (`\r`, the submit key), ESC, etc.
   *   - `\x7f` — DEL
   *
   * There is no length restriction: PTY writes are not subject to OS command-line
   * limits (CreateProcess's 32767-char cap on Windows applies only to spawned shells).
   * Shell metacharacters (`"`, `'`, `$`, backticks, `\`) are safe because no shell
   * parsing occurs.
   *
   * @param promptText The prompt text to check
   * @returns true if the prompt can be sent directly to the running TUI
   */
  protected canSendToRunningTerminal(promptText: string): boolean {
    if (isHarnessShellEscape(promptText)) {
      Log.debug(
        "[HarnessIntegration] Prompt starts with a harness shell escape, using file-based passing for terminal reuse"
      );
      return false;
    }

    if (/[\x00-\x1f\x7f]/.test(promptText)) {
      Log.debug(
        "[HarnessIntegration] Prompt contains control characters, using file-based passing for terminal reuse"
      );
      return false;
    }
    return true;
  }

  /**
   * Format an already-quoted path as an inline `@file` reference token, for
   * {@link ContextExpander.sanitizeReferences}'s rewrite of literal `@path`
   * mentions in prompt text. Base implementation is the CLI-native `@`
   * prefix; `CliIntegration` overrides this to honor `IHarnessAdapter.
   * formatFileReference` (e.g. Codex, which drops the `@` entirely) — the
   * same provider hook used for ctrlyoke-generated file references.
   */
  protected formatInlineFileReference(quotedPath: string): string {
    return `@${quotedPath}`;
  }

  /**
   * Get workspace root directory
   */
  protected getWorkspaceRoot(): string | undefined {
    return undefined;
  }

  /** Explicit execution root; getWorkspaceRoot retains its state-root meaning. */
  protected getExecutionWorkspaceRoot(): string | undefined {
    return this.getWorkspaceRoot();
  }

  /** Canonical source checkout used for read-only runtime artifact fallback. */
  protected getExecutionSourceCheckoutRoot(): string | undefined {
    return undefined;
  }

  /** Canonical checkout root visible to the harness during execution. */
  protected getExecutionCheckoutRoot(): string | undefined {
    return undefined;
  }

  /**
   * Get every directory that should be trusted as "inside the workspace" for
   * path-containment checks (e.g. `@file` prompt references). Defaults to
   * just `getWorkspaceRoot()`; overridden where a platform adapter can supply
   * the full multi-root list (see `CliIntegration`).
   */
  protected getWorkspaceRoots(): string[] {
    const root = this.getWorkspaceRoot();
    return root ? [root] : [];
  }

  /** Workspace roots visible to the harness process and prompt resolver. */
  protected getExecutionWorkspaceRoots(): string[] {
    const root = this.getExecutionWorkspaceRoot();
    return root ? [root] : [];
  }

  /**
   * Named roots (folder name → path) for folder-name-prefixed multi-root ref
   * resolution (`root2/src/index.ts`). Defaults to none; overridden where a
   * platform adapter can supply the full multi-root list (see `CliIntegration`).
   */
  protected getNamedWorkspaceRoots(): ResolverWorkspaceFolder[] {
    return [];
  }

  protected getExecutionNamedWorkspaceRoots(): ResolverWorkspaceFolder[] {
    return this.getNamedWorkspaceRoots();
  }

  protected getApprovedExternalRoots(
    workflowContext?: WorkflowContext
  ): string[] {
    const workspaceRoot = this.getWorkspaceRoot();
    if (!workspaceRoot) {
      return [];
    }

    const workflowRoots = workflowContext
      ? HarnessAdapterUtils.getWorkflowExternalRootsContext(
          workspaceRoot,
          workflowContext
        )
      : undefined;
    return ConfigurationUtils.getEffectiveApprovedExternalFileRoots(
      workflowRoots?.workspaceIdentity ??
        ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
      workflowRoots
        ? {
            identity: workflowRoots.identity,
            declaredRoots: workflowRoots.declaredRoots,
          }
        : undefined
    );
  }

  /** Semantic definition path used by execution-side reference expansion. */
  protected getExecutionSourceDefinitionPath(): string | undefined {
    return this.sourceDefinitionPath;
  }

  /** Whether workflow-relative refs have a safe execution-side base. */
  protected allowsWorkflowRelativeReferences(): boolean {
    return true;
  }

  /**
   * Return the trusted directory containing the authored workflow definition.
   * The run working copy is intentionally never used as this source.
   */
  protected getSourceDefinitionDir(
    workflowContext?: WorkflowContext
  ): string | undefined {
    return getTrustedSourceDefinitionDir(
      this.getExecutionSourceDefinitionPath(),
      Array.from(
        new Set([
          ...this.getExecutionWorkspaceRoots(),
          ...this.getApprovedExternalRoots(workflowContext),
        ])
      )
    );
  }

  /**
   * Set workflow progress tracking
   * Called by PromptQueue to update progress information
   */
  setWorkflowProgress(currentStep: number, totalSteps: number): void {
    this.workflowStep = currentStep;
    this.totalSteps = totalSteps;
  }

  /**
   * Get initialization status
   * Must be implemented by subclasses
   */
  abstract getInitializationStatus(): HarnessStatus;

  /**
   * Check if Harness is ready for workflows
   * Must be implemented by subclasses
   */
  abstract isReady(): boolean;

  /**
   * Cancel the current operation
   * Sets the shared cancellation flag and calls subclass-specific implementation
   */
  async cancel(): Promise<void> {
    this.isCancelling = true;
    await this.cancelImplementation();
  }

  /**
   * Subclass-specific cancellation logic
   * Must be implemented by subclasses to handle their specific cleanup
   */
  protected abstract cancelImplementation(): Promise<void>;

  /**
   * Reset cancellation flag (call before starting new operations)
   */
  protected resetCancellationFlag(): void {
    this.isCancelling = false;
  }

  /**
   * Get detailed status (optional - can be overridden by subclasses)
   * Default implementation returns basic information
   */
  getDetailedStatus(): {
    initializationStatus: HarnessStatus;
    isReady: boolean;
    message: string;
  } {
    const status = this.getInitializationStatus();
    let message = "";

    switch (status) {
      case HarnessStatus.Initializing:
        message = "🔍 Initializing Harness integration...";
        break;
      case HarnessStatus.Ready:
        message = "✅ Harness ready";
        break;
      case HarnessStatus.Unavailable:
        message = "❌ Harness unavailable";
        break;
    }

    return {
      initializationStatus: status,
      isReady: this.isReady(),
      message,
    };
  }

  // ============================================================
  // EXECUTION OUTPUT METHODS (CLI provides real values; other paths return undefined)
  // ============================================================

  /**
   * Get the last execution result (CLI-specific; returns undefined otherwise)
   * Includes response text, statistics, and exit code
   */
  getLastResult(): CliResult | undefined {
    return undefined;
  }

  /**
   * Get the last parsed output with structured data.
   * Contains tool calls, thinking blocks, and metadata.
   * Returns undefined for non-CLI integrations.
   */
  getLastParsedOutput(): UniversalCliOutput | undefined {
    return undefined;
  }

  /**
   * Get the last CLI command executed (for debugging)
   * Returns undefined for non-CLI integrations
   */
  getLastCliCommand(): string | undefined {
    return undefined;
  }

  getLastCliCommandSentToRunningTerminal(): boolean | undefined {
    return undefined;
  }

  /**
   * Get supplemental plain-text output captured for the last prompt-send
   * failure, such as the tail of PTY output from an interactive CLI crash.
   * Returns undefined when no additional failure output is available.
   */
  getLastFailureOutput(): string | undefined {
    return undefined;
  }

  /**
   * Retry integration detection by re-running initialize().
   */
  async retryDetection(): Promise<void> {
    await this.initialize();
  }

  /**
  /**
   * Check if the last sendPrompt failure was due to the CLI process exiting
   * before completion was detected. All CLI harnesses are TUIs that stay open
   * between prompts, so any process exit before a Stop hook or log-based
   * completion event is abnormal (Ctrl+C, crash, SIGKILL).
   * Returns false by default. CliIntegration overrides this.
   */
  wasLastFailureProcessExit(): boolean {
    return false;
  }

  wasLastFailureHarnessError(): boolean {
    return false;
  }

  wasLastFailureTimeout(): boolean {
    return false;
  }

  getLastFailureKind(): FailureKind | undefined {
    return undefined;
  }

  getLastFailureSource():
    import("../types/DashboardConstants").FailureSource | undefined {
    return undefined;
  }

  /**
   * Get the reason for the last sendPrompt failure
   * Returns the failure reason and resets it to null
   * Returns "Failed to send prompt" as default if no specific reason was set
   */
  getLastFailureReason(): string {
    const reason = this.lastFailureReason || "Failed to send prompt";
    this.lastFailureReason = null; // Reset after reading
    return reason;
  }

  /**
   * Check if this is a CLI-based integration
   * Returns false by default. CLI integrations override to return true.
   * Use this for CLI-specific features like output logging, token display, etc.
   */
  isCli(): boolean {
    return false;
  }

  /**
   * Close any open interactive terminal without fully disposing the integration.
   * No-op for non-CLI integrations. Overridden by CliIntegration.
   * Called by WorkflowInstance before switching to a different harness mid-workflow,
   * so the outgoing integration's terminal is not orphaned.
   */
  closeTerminal(_reason: TerminalEndReason): void {}
}
