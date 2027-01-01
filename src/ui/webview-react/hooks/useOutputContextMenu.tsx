import { useState, useCallback } from "react";
import {
  ContextMenu,
  type ContextMenuEntry,
  type ContextMenuState,
} from "../components/shared/ContextMenu";
import { findOutputRowKey } from "@utils/outputDom";
import {
  messageEvents,
  type AttemptKeyResolver,
  type OutputRenderRow,
} from "@utils/outputRows";
import {
  buildOutputEventEntries,
  type OutputEventMenuActions,
} from "@utils/outputEventMenu";
import { indexToolCallKinds } from "@utils/outputRowEventKind";
import { describeRowDetails } from "@utils/outputRowDetails";
import { writeClipboardText } from "@utils/clipboard";
import { getStepAssistantTextForCopy } from "@utils/outputUtils";
import type { OutputMessage } from "@utils/outputProjection";
import type { CliOutput as CliOutputType } from "../types/cliEvents";
import { FINAL_STEP_PHASES } from "../types/messages";
import {
  OUTPUT_MESSAGE_TYPES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { getOutputTargetStepName, getTargetKey } from "@utils/outputProjection";
import { formatStepTargetLabel } from "@root/utils/FinalStepLabels";
import { generateSingleStepMarkdownExport } from "@utils/markdownExport";
import {
  OUTPUT_COPY_MENU_LABELS,
  OUTPUT_COPY_MENU_TITLES,
  formatCopyAllResponsesLabel,
  getStepCopyLabels,
} from "@utils/outputCopyMenuLabels";
import { isScriptOutput } from "@utils/outputRenderUtils";
import {
  createOutputMessageFilter,
  hasActiveContentFilters,
  isOutputPartHidden,
  isOutputRowHiddenByHand,
  type OutputContentFilters,
  type OutputMessageEventFilter,
} from "@utils/outputMessageFilter";
import { HISTORY_EVENT_KINDS } from "@root/types/DashboardConstants";
import { SCRIPT_EVENT_KIND_BY_SOURCE } from "@root/utils/HistoryEventKinds";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  useOutputBookmarkActions,
  type ResolvedOutputBookmarks,
} from "./useOutputBookmarks";
import { buildOutputBookmarkEntry } from "@utils/outputBookmarkMenu";
import {
  KEEP_OUTPUT,
  copyBuiltFromOutputs,
  type OutputResolver,
} from "@utils/copyBuiltFromOutputs";

interface CopyAllResponsesSteps {
  steps: readonly WorkflowStep[];
  finalStep: WorkflowStep | null;
}

/**
 * The text a prompt step sent, or a script step's command. `cliCommand` is
 * the spawned harness command line for a prompt step, so it is never used as
 * the prompt.
 */
function getCopyAllInput(
  msg: OutputMessage,
  output: CliOutputType
): { label: string; text: string } | undefined {
  if (isScriptOutput(output)) {
    const command = output.cliCommand?.trim();
    return command ? { label: "Command", text: command } : undefined;
  }
  const prompt = msg.prompt?.trim();
  return prompt ? { label: "Prompt", text: prompt } : undefined;
}

/** The output filters Copy All applies, with the decision made per output. */
interface CopyAllFiltering {
  filters: OutputContentFilters;
  filterOutput: OutputMessageEventFilter;
}

function buildCopyAllText(
  allMessages: OutputMessage[],
  lastCliIndexPerStep: Map<string, number>,
  hiddenTargetKeys: readonly string[],
  { steps, finalStep }: CopyAllResponsesSteps,
  resolveOutput: OutputResolver = KEEP_OUTPUT,
  filtering?: CopyAllFiltering
): string {
  const hiddenKeys = new Set(hiddenTargetKeys);
  const seen = new Map<string, OutputMessage["target"]>();
  for (const msg of allMessages) {
    const key = getTargetKey(msg.target);
    if (!seen.has(key)) seen.set(key, msg.target);
  }

  const parts: string[] = [];

  for (const [key, target] of seen) {
    const lastCliIdx = lastCliIndexPerStep.get(key);
    if (lastCliIdx === undefined) continue;

    const msg = allMessages[lastCliIdx];
    if (msg?.type !== OUTPUT_MESSAGE_TYPES.CLI) continue;

    const resolved = resolveOutput(msg.data as CliOutputType);
    // A filtered copy is a new object, so the copy-text cache keyed by the
    // output never hands back the unfiltered text.
    const output = filtering ? filtering.filterOutput(resolved, msg) : resolved;
    const isFinalStep = target.kind === FINAL_STEP_PHASES.FINAL_STEP;

    if (hiddenKeys.has(key)) continue;

    const stepLabel = formatStepTargetLabel(isFinalStep, target.index);
    const stepName = getOutputTargetStepName(target, steps, finalStep);
    const header = stepName ? `${stepLabel}: ${stepName}` : stepLabel;

    const partKind = output.source
      ? SCRIPT_EVENT_KIND_BY_SOURCE[output.source]
      : undefined;
    const inputHidden =
      isOutputPartHidden(
        partKind ?? HISTORY_EVENT_KINDS.PROMPT,
        filtering?.filters
      ) ||
      isOutputRowHiddenByHand(
        partKind ? OUTPUT_ROW_KINDS.SCRIPT_COMMAND : OUTPUT_ROW_KINDS.PROMPT,
        msg,
        filtering?.filters,
        output.source
      );
    // Events were filtered one by one above. What is left to decide here is
    // text with no structured events: a script's output or a plain response.
    const outputHidden =
      !output.structured?.events?.length &&
      (isOutputPartHidden(
        partKind ?? HISTORY_EVENT_KINDS.RESPONSE,
        filtering?.filters
      ) ||
        isOutputRowHiddenByHand(
          partKind
            ? OUTPUT_ROW_KINDS.SCRIPT_OUTPUT
            : OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
          msg,
          filtering?.filters,
          output.source
        ));
    const input = inputHidden ? undefined : getCopyAllInput(msg, output);
    const outputText = outputHidden
      ? undefined
      : getStepAssistantTextForCopy(output);

    if (input || outputText) {
      const section: string[] = [`=== ${header} ===`];
      if (input) section.push(`\n${input.label}:\n${input.text}`);
      if (outputText) {
        const outputLabel = isScriptOutput(output) ? "Output" : "Response";
        section.push(`\n${outputLabel}:\n${outputText}`);
      }
      parts.push(section.join("\n"));
    }
  }

  return parts.join("\n\n---\n\n");
}

/**
 * Each step's last output among the attempts that are not hidden, and whether
 * any output was passed over. A step hidden as a whole lists no attempts, so
 * it keeps its last output.
 */
function findLastVisibleCliIndexPerStep(
  allMessages: readonly OutputMessage[],
  lastCliIndexPerStep: Map<string, number>,
  hiddenAttemptKeys: readonly string[],
  attemptKeyOf: AttemptKeyResolver
): { lastVisibleCliIndex: Map<string, number>; hasHiddenAttempts: boolean } {
  const hidden = new Set(hiddenAttemptKeys);
  const visible = new Map<string, number>();
  let hasHiddenAttempts = false;
  if (hidden.size === 0) {
    return { lastVisibleCliIndex: lastCliIndexPerStep, hasHiddenAttempts };
  }
  allMessages.forEach((message, index) => {
    const attemptKey = attemptKeyOf(message);
    if (attemptKey !== undefined && hidden.has(attemptKey)) {
      hasHiddenAttempts = true;
    } else if (message.type === OUTPUT_MESSAGE_TYPES.CLI) {
      visible.set(getTargetKey(message.target), index);
    }
  });
  return { lastVisibleCliIndex: visible, hasHiddenAttempts };
}

/**
 * The row under the pointer: the clicked element when there is one, else
 * whatever sits at the point (a touch long press reports only coordinates).
 */
function findRowAt(
  x: number,
  y: number,
  target: EventTarget | null | undefined,
  rows: readonly OutputRenderRow[]
): OutputRenderRow | undefined {
  const element =
    target instanceof Element
      ? target
      : typeof document.elementFromPoint === "function"
        ? document.elementFromPoint(x, y)
        : null;
  const rowKey = findOutputRowKey(element);
  return rowKey === undefined
    ? undefined
    : rows.find((row) => row.key === rowKey);
}

/**
 * The Details submenu: the row's start time, duration and step (or a step
 * header's whole description), one item per line that copies that line, and a
 * Copy Details item for all of them. Kept in a submenu so the menu stays as
 * short as it was, and so nothing appears until it is asked for.
 */
function buildDetailsEntry(details: readonly string[] | undefined) {
  const submenu: ContextMenuEntry[] = details
    ? [
        ...details.map((line) => ({
          label: line,
          icon: "codicon-copy",
          disabled: false,
          title: "Copy this line",
          onClick: () => void writeClipboardText(line),
        })),
        { type: "divider" as const },
        {
          label: "Copy Details",
          icon: "codicon-copy",
          disabled: false,
          onClick: () => void writeClipboardText(details.join("\n")),
        },
      ]
    : [];
  return {
    label: "Details",
    icon: "codicon-info",
    disabled: !details,
    title: "When this line started, how long it took, and its step",
    disabledTitle: "No details for this line",
    submenu,
  };
}

interface UseOutputContextMenuOptions {
  anchorScrollFractions?: Map<string, number>;
  allMessages: OutputMessage[];
  hiddenTargetKeys: readonly string[];
  /** Attempts hidden on their own; copies leave them out. */
  hiddenAttemptKeys: readonly string[];
  attemptKeyOf: AttemptKeyResolver;
  stepScrollFractions: Map<string, number>;
  lastCliIndexPerStep: Map<string, number>;
  /** The rendered output rows, for the Details of the row under the pointer. */
  rows: readonly OutputRenderRow[];
  /** The run's bookmarks, resolved against `rows`. */
  bookmarks: ResolvedOutputBookmarks;
  /** Workflow steps, used to name each section of Copy All Responses. */
  steps: readonly WorkflowStep[];
  finalStep: WorkflowStep | null;
  /** The kind, scope, subagent, child-output and single-event filters; absent when none. */
  filters?: OutputContentFilters;
  /** Kinds the event type filter hides. */
  hiddenEventKinds: readonly HistoryEventKind[];
  /** Hides and shows events for the event under the pointer. */
  eventActions: OutputEventMenuActions;
  onOpenFind: () => void;
}

export function useOutputContextMenu({
  anchorScrollFractions,
  allMessages,
  hiddenTargetKeys,
  hiddenAttemptKeys,
  attemptKeyOf,
  stepScrollFractions,
  lastCliIndexPerStep,
  rows,
  bookmarks,
  steps,
  finalStep,
  filters,
  hiddenEventKinds,
  eventActions,
  onOpenFind,
}: UseOutputContextMenuOptions) {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const { addBookmark, recolorBookmark, removeBookmark } =
    useOutputBookmarkActions();
  const hasBookmarkRun = useWorkflowStore(
    (state) => state.outputBookmarksRunAddress !== null
  );
  const bookmarksReadOnly = useWorkflowStore(
    (state) => state.outputBookmarksReadOnly
  );

  const openContextMenu = useCallback(
    (
      x: number,
      y: number,
      scrollContainer: HTMLDivElement,
      target?: EventTarget | null
    ) => {
      // Capture selection before the menu click clears it
      const selectedText = window.getSelection()?.toString() ?? "";
      const hoveredRow = findRowAt(x, y, target, rows);
      const hoveredRowDetails = hoveredRow
        ? describeRowDetails(hoveredRow)
        : undefined;

      const containerRect = scrollContainer.getBoundingClientRect();
      const clickPixelPos = y - containerRect.top + scrollContainer.scrollTop;
      const scrollHeight = scrollContainer.scrollHeight;
      const clickFraction = scrollHeight > 0 ? clickPixelPos / scrollHeight : 0;

      // Find the step with the largest scroll fraction at or above the click
      let hoveredStepKey: string | null = null;
      let bestFraction = -1;
      for (const [key, fraction] of anchorScrollFractions ??
        stepScrollFractions) {
        if (fraction <= clickFraction && fraction > bestFraction) {
          bestFraction = fraction;
          hoveredStepKey = key;
        }
      }

      const { lastVisibleCliIndex, hasHiddenAttempts } =
        findLastVisibleCliIndexPerStep(
          allMessages,
          lastCliIndexPerStep,
          hiddenAttemptKeys,
          attemptKeyOf
        );

      let hoveredOutputText: string | undefined;
      let hoveredOutput: CliOutputType | undefined;
      let hoveredTarget: OutputMessage["target"] | undefined;
      let hoveredPrompt: string | undefined;
      if (hoveredStepKey) {
        const lastCliIdx = lastVisibleCliIndex.get(hoveredStepKey);
        if (lastCliIdx !== undefined) {
          const msg = allMessages[lastCliIdx];
          if (msg?.type === OUTPUT_MESSAGE_TYPES.CLI) {
            hoveredOutput = msg.data as CliOutputType;
            hoveredTarget = msg.target;
            hoveredPrompt = msg.prompt;
            hoveredOutputText = getStepAssistantTextForCopy(hoveredOutput);
          }
        }
      }

      // Rows the pane shows although a filter hides them are in a run the
      // user expanded, so a filtered copy keeps them.
      const filtering: CopyAllFiltering | undefined = hasActiveContentFilters(
        filters
      )
        ? {
            filters,
            filterOutput: createOutputMessageFilter(allMessages, filters, rows),
          }
        : undefined;
      const copyAllText = buildCopyAllText(
        allMessages,
        lastVisibleCliIndex,
        hiddenTargetKeys,
        { steps, finalStep },
        KEEP_OUTPUT,
        filtering
      );
      const presentTargetKeys = new Set(
        allMessages.map((message) => getTargetKey(message.target))
      );
      const hiddenStepCount = hiddenTargetKeys.filter((key) =>
        presentTargetKeys.has(key)
      ).length;
      const isCopyFiltered = !!filtering || hasHiddenAttempts;
      const hasAnyOutput = allMessages.some(
        (m) => m.type === OUTPUT_MESSAGE_TYPES.CLI
      );
      const hoveredCopyLabels = getStepCopyLabels(
        !!hoveredOutput && isScriptOutput(hoveredOutput)
      );
      let toolCallKinds: ReadonlyMap<string, HistoryEventKind> | undefined;
      const eventEntries = buildOutputEventEntries({
        row: hoveredRow,
        hiddenEventKinds,
        // Only a tool result drawn apart from its call needs the index.
        toolCallKind: (id) =>
          (toolCallKinds ??= indexToolCallKinds(
            allMessages.flatMap((message) => messageEvents(message))
          )).get(id),
        actions: eventActions,
      });

      setContextMenu({
        x,
        y,
        items: [
          {
            label: "Copy",
            icon: "codicon-copy",
            disabled: false,
            onClick: () => {
              if (selectedText) void writeClipboardText(selectedText);
            },
          },
          { type: "divider" },
          eventEntries.copy,
          {
            label: formatCopyAllResponsesLabel(hiddenStepCount, isCopyFiltered),
            icon: "codicon-copy",
            disabled: !hasAnyOutput || copyAllText.length === 0,
            title: isCopyFiltered
              ? OUTPUT_COPY_MENU_TITLES.ALL_RESPONSES_FILTERED
              : OUTPUT_COPY_MENU_TITLES.ALL_RESPONSES,
            disabledTitle: "No output to copy",
            onClick: () => {
              void copyBuiltFromOutputs((resolve) =>
                buildCopyAllText(
                  allMessages,
                  lastVisibleCliIndex,
                  hiddenTargetKeys,
                  { steps, finalStep },
                  resolve,
                  filtering
                )
              );
            },
          },
          {
            label: hoveredCopyLabels.outputMenu,
            icon: "codicon-copy",
            disabled: !hoveredOutputText,
            title: hoveredCopyLabels.title,
            disabledTitle: hoveredStepKey
              ? "No output to copy for this step"
              : "No step under cursor",
            onClick: () => {
              if (!hoveredOutput) return;
              const output = hoveredOutput;
              void copyBuiltFromOutputs((resolve) =>
                getStepAssistantTextForCopy(resolve(output))
              );
            },
          },
          {
            label: OUTPUT_COPY_MENU_LABELS.COPY_STEP_TRANSCRIPT,
            icon: "codicon-copy",
            disabled: !hoveredOutput || !hoveredTarget,
            title: hoveredCopyLabels.transcriptTitle,
            disabledTitle: hoveredStepKey
              ? "No output to copy for this step"
              : "No step under cursor",
            onClick: () => {
              if (!hoveredOutput || !hoveredTarget) return;
              const output = hoveredOutput;
              const target = hoveredTarget;
              const prompt = hoveredPrompt;
              void copyBuiltFromOutputs((resolve) =>
                generateSingleStepMarkdownExport(
                  resolve(output),
                  target,
                  prompt
                )
              );
            },
          },
          { type: "divider" },
          buildOutputBookmarkEntry({
            row: hoveredRow,
            bookmark: hoveredRow && bookmarks.byRowKey.get(hoveredRow.key),
            hasRun: hasBookmarkRun,
            readOnly: bookmarksReadOnly,
            actions: { addBookmark, recolorBookmark, removeBookmark },
          }),
          eventEntries.visibility,
          eventEntries.kind,
          { type: "divider" },
          {
            label: "Find in Output",
            icon: "codicon-search",
            disabled: false,
            onClick: () => {
              onOpenFind();
            },
          },
          { type: "divider" },
          buildDetailsEntry(hoveredRowDetails),
        ],
      });
    },
    [
      anchorScrollFractions,
      allMessages,
      hiddenTargetKeys,
      hiddenAttemptKeys,
      attemptKeyOf,
      stepScrollFractions,
      lastCliIndexPerStep,
      rows,
      steps,
      finalStep,
      filters,
      hiddenEventKinds,
      eventActions,
      onOpenFind,
      bookmarks,
      hasBookmarkRun,
      bookmarksReadOnly,
      addBookmark,
      recolorBookmark,
      removeBookmark,
    ]
  );

  const outputContextMenuPortal = contextMenu ? (
    <ContextMenu {...contextMenu} onClose={() => setContextMenu(null)} />
  ) : null;

  return { openContextMenu, outputContextMenuPortal };
}
