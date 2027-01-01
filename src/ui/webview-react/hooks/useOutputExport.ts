import { useCallback, useMemo, useRef, useState } from "react";
import { getVsCodeApi, isStandalone } from "@hooks/useVsCodeApi";
import { parseRangeNotation } from "@root/utils/RangeNotationParser";
import {
  generateMarkdownExport,
  sortByOutputOrder,
  type ExportOptions,
} from "@utils/markdownExport";
import {
  getOutputTargetStepName,
  getTargetKey,
  mapOrderedHistoryEntriesToMessages,
  type OutputMessage,
} from "@utils/outputProjection";
import {
  writeClipboardText,
  writeClipboardTextDeferred,
} from "@utils/clipboard";
import type { WorkflowStep } from "@store/workflowStore";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  OUTPUT_MESSAGE_TYPES,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import { WebviewLog } from "@/utils/logger";
import { getErrorMessage } from "@root/utils/ErrorUtils";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { generatePagedMarkdownExport } from "@utils/markdownExportPaged";
import { loadBodiesFor } from "@utils/runViewBodies";
import { RunViewPageLoadError } from "@utils/runViewPageFetcher";
import { reportRunViewBodiesFailure } from "@utils/runViewPageLoader";
import { notifyUser } from "@utils/notifyUser";
import { reportClipboardWriteFailure } from "@utils/copyBuiltFromOutputs";
import {
  createOutputMessageFilter,
  hasActiveContentFilters,
  type OutputContentFilters,
} from "@utils/outputMessageFilter";
import type { CliOutput as CliOutputType } from "@/types/cliEvents";
import type { AttemptKeyResolver } from "@utils/outputRows";

interface UseOutputExportInput {
  allMessages: OutputMessage[];
  currentStep: number;
  executionState: string;
  fileName: string | null;
  finalStep: WorkflowStep | null;
  historyOrderedEntries?: OrderedHistoryEntry[];
  liveOrderedEntries?: OrderedHistoryEntry[];
  isViewingHistory: boolean;
  hiddenTargetKeys: readonly string[];
  /** Attempts hidden on their own; a content filter, like `filters`. */
  hiddenAttemptKeys: readonly string[];
  attemptKeyOf: AttemptKeyResolver;
  /** The kind, scope, subagent, child-output and single-event filters; absent when none. */
  filters?: OutputContentFilters;
  steps: WorkflowStep[];
  totalSteps: number;
}

function getVisibleStepRange(
  orderedMessages: readonly OutputMessage[],
  hiddenTargetKeys: readonly string[]
): string {
  if (hiddenTargetKeys.length === 0) return "";

  const hiddenKeys = new Set(hiddenTargetKeys);
  const seenKeys = new Set<string>();
  const visibleStepNumbers: number[] = [];
  for (const message of orderedMessages) {
    if (message.type !== OUTPUT_MESSAGE_TYPES.CLI) continue;

    const key = getTargetKey(message.target);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    if (!hiddenKeys.has(key)) {
      visibleStepNumbers.push(seenKeys.size);
    }
  }

  return visibleStepNumbers.join(",");
}

export function useOutputExport({
  allMessages,
  currentStep,
  executionState,
  fileName,
  finalStep,
  historyOrderedEntries,
  liveOrderedEntries,
  isViewingHistory,
  hiddenTargetKeys,
  hiddenAttemptKeys,
  attemptKeyOf,
  filters,
  steps,
  totalSteps,
}: UseOutputExportInput) {
  const [modalOpen, setModalOpen] = useState(false);
  const [includeCommand, setIncludeCommand] = useState(true);
  const [includeMetadata, setIncludeMetadata] = useState(true);
  const [stepRange, setStepRange] = useState("");
  const [stepRangeError, setStepRangeError] = useState(false);
  // null until the user touches the box, so it follows "ticked while a filter
  // is active" as filters change.
  const [applyFiltersChoice, setApplyFiltersChoice] = useState<boolean | null>(
    null
  );
  // One paged export at a time; a second click while pages load is ignored.
  const exportingRef = useRef(false);

  const exportOrderedEntries = isViewingHistory
    ? historyOrderedEntries
    : liveOrderedEntries;
  // Export order is fixed here once, so the step numbers in the range
  // prompt, the step count and the generated markdown always agree.
  const exportMessages = useMemo(() => {
    if (exportOrderedEntries?.length) {
      return mapOrderedHistoryEntriesToMessages(exportOrderedEntries);
    }
    return sortByOutputOrder(
      allMessages.filter((message) => !message.isActivity)
    );
  }, [allMessages, exportOrderedEntries]);

  const isInHiddenAttempt = useMemo(() => {
    const hidden = new Set(hiddenAttemptKeys);
    return (message: OutputMessage): boolean => {
      if (hidden.size === 0) return false;
      const attemptKey = attemptKeyOf(message);
      return attemptKey !== undefined && hidden.has(attemptKey);
    };
  }, [attemptKeyOf, hiddenAttemptKeys]);
  const hasHiddenAttempts = useMemo(
    () => exportMessages.some(isInHiddenAttempt),
    [exportMessages, isInHiddenAttempt]
  );
  const hasOutputFilters =
    hasActiveContentFilters(filters) || hasHiddenAttempts;
  const applyOutputFilters = hasOutputFilters && (applyFiltersChoice ?? true);

  const visibleStepRange = useMemo(
    () => getVisibleStepRange(exportMessages, hiddenTargetKeys),
    [exportMessages, hiddenTargetKeys]
  );

  const openModal = useCallback(() => {
    setStepRange(visibleStepRange);
    setStepRangeError(false);
    setApplyFiltersChoice(null);
    setModalOpen(true);
  }, [visibleStepRange]);

  const closeModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const updateStepRange = useCallback((value: string) => {
    setStepRange(value);
    setStepRangeError(false);
  }, []);

  const totalCliSteps = useMemo(() => {
    const seen = new Set<string>();
    for (const msg of exportMessages) {
      if (msg.type === OUTPUT_MESSAGE_TYPES.CLI) {
        seen.add(getTargetKey(msg.target));
      }
    }
    return seen.size;
  }, [exportMessages]);

  const buildExportMessages = useCallback(() => {
    // Hidden events are left out of a copy of each message. Runs the user
    // expanded with Show are view state, so they do not affect an export.
    const filterOutput = createOutputMessageFilter(
      exportMessages,
      applyOutputFilters ? filters : undefined
    );
    return exportMessages.map((msg) => ({
      omitted: applyOutputFilters && isInHiddenAttempt(msg),
      type: msg.type,
      target: msg.target,
      timestamp: msg.timestamp,
      sequence: msg.sequence,
      data:
        msg.type === OUTPUT_MESSAGE_TYPES.CLI
          ? filterOutput(msg.data as CliOutputType, msg)
          : msg.data,
      prompt: msg.prompt,
      attemptIndex: msg.attemptIndex,
      runIndex: msg.runIndex,
      stepName:
        msg.type === OUTPUT_MESSAGE_TYPES.CLI
          ? getOutputTargetStepName(msg.target, steps, finalStep)
          : undefined,
    }));
  }, [
    applyOutputFilters,
    exportMessages,
    filters,
    finalStep,
    isInHiddenAttempt,
    steps,
  ]);

  /**
   * Build the markdown for the modal's current options, or null when the
   * step range is invalid (flagged in the modal) or generation fails. A paged
   * run view loads its bodies chunk by chunk, so it answers with a promise; an
   * unpaged one answers at once, as it always has.
   */
  const buildMarkdownContent = useCallback(():
    string | null | Promise<string | null> => {
    let parsedRange: number[] | undefined;
    if (stepRange.trim()) {
      const parsed = parseRangeNotation(stepRange);
      if (!parsed) {
        setStepRangeError(true);
        return null;
      }
      parsedRange = parsed;
    }

    const exportOptions: ExportOptions = {
      includeCommand,
      includeMetadata,
      stepRange: parsedRange,
    };
    const metadata = {
      fileName: fileName || "Unknown",
      executionState,
      currentStep,
      totalSteps,
    };

    try {
      const pagesStore = useRunViewPagesStore.getState();
      if (pagesStore.paged) {
        const { pageTableById } = pagesStore;
        return generatePagedMarkdownExport(
          buildExportMessages(),
          metadata,
          { preordered: true, exportOptions },
          {
            loadBodies: (outputs) => loadBodiesFor(outputs),
            pageBytes: (id) => pageTableById[id]?.bytes ?? 0,
            onProgress: (progress) =>
              WebviewLog.info(
                `[RunViewPaging] export ${progress.pagesDone}/${progress.pagesTotal} pages, ${progress.itemsDone}/${progress.itemsTotal} items`
              ),
          }
        ).catch((error: unknown) => {
          if (error instanceof RunViewPageLoadError) {
            WebviewLog.warn(
              `[RunViewPaging] export could not load bodies: ${getErrorMessage(error)}`
            );
            reportRunViewBodiesFailure();
          } else {
            WebviewLog.error(
              "[useOutputExport] Failed to generate markdown export",
              error
            );
          }
          return null;
        });
      }
      return generateMarkdownExport(buildExportMessages(), metadata, {
        preordered: true,
        exportOptions,
      });
    } catch (error) {
      WebviewLog.error(
        "[useOutputExport] Failed to generate markdown export",
        error
      );
      return null;
    }
  }, [
    buildExportMessages,
    currentStep,
    executionState,
    fileName,
    includeCommand,
    includeMetadata,
    stepRange,
    totalSteps,
  ]);

  /**
   * Runs `deliver` with the finished markdown. A pending (paged) build closes
   * the modal first, so the user can keep working while pages load, and ends
   * with a notification; nothing is delivered when it fails.
   */
  const withMarkdownContent = useCallback(
    (deliver: (content: string) => void) => {
      // Check before building: a paged build starts loading pages at once.
      if (exportingRef.current) return;
      const content = buildMarkdownContent();
      if (content === null) return;
      if (typeof content === "string") {
        deliver(content);
        return;
      }
      exportingRef.current = true;
      setModalOpen(false);
      notifyUser("Preparing export…", USER_FEEDBACK_SEVERITY.INFO);
      void content
        .then((resolved) => {
          if (resolved === null) return;
          deliver(resolved);
        })
        .finally(() => {
          exportingRef.current = false;
        });
    },
    [buildMarkdownContent]
  );

  const copyExport = useCallback(() => {
    if (exportingRef.current) return;
    const content = buildMarkdownContent();
    if (content === null) return;
    if (typeof content === "string") {
      setModalOpen(false);
      writeClipboardText(content).catch((error: unknown) => {
        WebviewLog.error(
          "[useOutputExport] Failed to copy markdown export",
          error
        );
      });
      return;
    }
    // A paged export outlasts the click's user activation, so the clipboard
    // write starts here, inside the click, with a promise for the markdown.
    exportingRef.current = true;
    setModalOpen(false);
    notifyUser("Preparing export…", USER_FEEDBACK_SEVERITY.INFO);
    let produced = false;
    void writeClipboardTextDeferred(
      content.then((markdown) => {
        produced = markdown !== null;
        return markdown;
      })
    )
      .then((written) => {
        // A failed build already reported itself; only a refused write is new.
        if (!written && produced) reportClipboardWriteFailure();
      })
      .finally(() => {
        exportingRef.current = false;
      });
  }, [buildMarkdownContent]);

  const confirmExport = useCallback(() => {
    withMarkdownContent((markdownContent) => {
      setModalOpen(false);

      if (isStandalone) {
        const blob = new Blob([markdownContent], { type: "text/markdown" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `${fileName ?? "output"}.md`;
        anchor.click();
        URL.revokeObjectURL(url);
        return;
      }

      getVsCodeApi()?.postMessage({
        type: MESSAGE_TYPES.EXPORT_OUTPUT,
        content: markdownContent,
        fileName,
      });
    });
  }, [withMarkdownContent, fileName]);

  return {
    applyOutputFilters,
    closeModal,
    confirmExport,
    copyExport,
    includeCommand,
    includeMetadata,
    hasOutputFilters,
    isStandaloneMode: isStandalone,
    modalOpen,
    openModal,
    setApplyOutputFilters: setApplyFiltersChoice,
    setIncludeCommand,
    setIncludeMetadata,
    stepRange,
    stepRangeError,
    totalCliSteps,
    updateStepRange,
  };
}
