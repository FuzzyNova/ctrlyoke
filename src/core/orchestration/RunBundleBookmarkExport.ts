import {
  CLI_EVENT_TYPES,
  StepOutputTextMode,
} from "../../types/DashboardConstants";
import type { CliEvent } from "../../types/CliOutputTypes";
import type {
  OutputBookmarkAnchor,
  OutputBookmarksFile,
} from "../../types/OutputBookmarkTypes";
import type { LegacyCliOutputV1 } from "../../types/WorkflowTimelineTypes";
import { normalizeCliEventsWithSource } from "../../utils/CliEventNormalizer";
import {
  bookmarkSnippetsMatch,
  getBookmarkMatchText,
  getBookmarkSnippet,
} from "../../utils/OutputBookmarkAnchors";
import { getStepOutputText } from "../../utils/StepOutputText";

interface TrackedAnchor {
  source: OutputBookmarkAnchor;
  portable: OutputBookmarkAnchor;
}

interface SourcedOutputEvent {
  event: Pick<CliEvent, "type" | "data">;
  sourceIndex: number;
}

const textEvent = (text: string) => ({
  type: CLI_EVENT_TYPES.TEXT,
  data: { text },
});

function normalizedOutput(output: LegacyCliOutputV1): SourcedOutputEvent[] {
  const events = output.structured?.events;
  return events?.length
    ? normalizeCliEventsWithSource(events)
    : [
        {
          event: textEvent(
            getStepOutputText(
              { output, scriptOutput: output.scriptOutput },
              StepOutputTextMode.TRANSCRIPT
            )
          ),
          sourceIndex: 0,
        },
      ];
}

/** Keeps only anchor metadata between events. */
export class RunBundleBookmarkExport {
  private readonly bySequence = new Map<number, TrackedAnchor[]>();

  constructor(source: OutputBookmarksFile, portable: OutputBookmarksFile) {
    for (const [index, bookmark] of source.bookmarks.entries()) {
      const sequence = bookmark.anchor.sequence;
      const tracked = {
        source: bookmark.anchor,
        portable: portable.bookmarks[index].anchor,
      };
      const existing = this.bySequence.get(sequence);
      if (existing) existing.push(tracked);
      else this.bySequence.set(sequence, [tracked]);
    }
  }

  move(from: number, to: number): void {
    const anchors = this.bySequence.get(from);
    if (!anchors) return;
    this.bySequence.delete(from);
    for (const { portable } of anchors) portable.sequence = to;
    const existing = this.bySequence.get(to);
    if (existing) existing.push(...anchors);
    else this.bySequence.set(to, anchors);
  }

  finishChunk(sequence: number, chunk: string, exported: string): void {
    const anchors = this.bySequence.get(sequence);
    if (!anchors) return;
    const sourceText = getBookmarkMatchText(textEvent(chunk));
    const portableEvent = textEvent(exported);
    const portableText = getBookmarkMatchText(portableEvent);
    for (const { source, portable } of anchors) {
      if (portable.eventType !== CLI_EVENT_TYPES.TEXT) continue;
      if (source.sequence !== sequence) {
        // A later chunk's snippet may now be in the middle of the joined row.
        portable.eventIndex = 0;
        portable.snippet = getBookmarkSnippet(portableEvent);
      } else if (
        prefixMatch(sourceText, source.snippet) &&
        !prefixMatch(portableText, portable.snippet)
      ) {
        portable.snippet = getBookmarkSnippet(portableEvent);
      }
    }
  }

  finishStructured(
    sequence: number,
    source: readonly CliEvent[],
    portable: readonly CliEvent[]
  ): void {
    const anchors = this.bySequence.get(sequence);
    if (!anchors) return;
    this.finishEvents(
      anchors,
      normalizeCliEventsWithSource(source),
      normalizeCliEventsWithSource(portable)
    );
  }

  finishResult(
    sequence: number,
    source: LegacyCliOutputV1,
    portable: LegacyCliOutputV1
  ): void {
    const anchors = this.bySequence.get(sequence);
    if (!anchors) return;
    this.finishEvents(
      anchors,
      normalizedOutput(source),
      normalizedOutput(portable)
    );
  }

  private finishEvents(
    anchors: TrackedAnchor[],
    originalEvents: SourcedOutputEvent[],
    exportedEvents: SourcedOutputEvent[]
  ): void {
    const originalText = new Map(
      originalEvents.map(({ event, sourceIndex }) => [
        sourceIndex,
        getBookmarkMatchText(event),
      ])
    );
    const candidates = exportedEvents.map(
      ({ event, sourceIndex }, eventIndex) => ({
        event,
        eventIndex,
        original: originalText.get(sourceIndex),
        exported: getBookmarkMatchText(event),
      })
    );
    for (const { source, portable } of anchors) {
      const moved = source.sequence !== portable.sequence;
      // A moved chunk may be inside a larger text block. For other anchors
      // keep the original index: a structured slice can normalize across
      // batches. Recover its snippet only if the source match is unique.
      const matches = candidates.filter(
        (candidate) =>
          candidate.event.type === portable.eventType &&
          (moved
            ? matchesChunk(candidate.original, source.snippet) ||
              matchesChunk(candidate.exported, portable.snippet)
            : prefixMatch(candidate.original, source.snippet))
      );
      const match = matches.length === 1 ? matches[0] : undefined;
      if (match) {
        if (moved) portable.eventIndex = match.eventIndex;
        // Redact/rewrite the complete event before taking a new snippet if
        // the stored prefix ended partway through a secret or path.
        if (!prefixMatch(match.exported, portable.snippet))
          portable.snippet = getBookmarkSnippet(match.event);
      } else if (moved) {
        // Leave index lookup out of range so the resolver can only use its
        // unique snippet fallback. Index 0 could select an unrelated row.
        portable.eventIndex = exportedEvents.length;
      }
    }
  }
}

function prefixMatch(
  text: string | undefined,
  snippet: string | undefined
): boolean {
  return !!text && !!snippet && bookmarkSnippetsMatch(text, snippet);
}

function matchesChunk(
  text: string | undefined,
  snippet: string | undefined
): boolean {
  return (
    !!text && !!snippet && (text.includes(snippet) || snippet.startsWith(text))
  );
}
