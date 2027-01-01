import * as path from "path";
import type { OutputBookmarksFile } from "../../types/OutputBookmarkTypes";
import {
  TIMELINE_STORAGE_FILES,
  type WorkflowTimelineEvent,
  type WorkflowTimelineEventDraft,
} from "../../types/WorkflowTimelineTypes";
import { writeFileAtomic } from "../../utils/AtomicFileUtils";
import { runStateWriteOptions } from "../../utils/RunStateWrites";

/** Tracks only the source sequences referenced by a run's bookmarks. */
export class RunBundleBookmarkImport {
  private readonly sequences = new Map<number, number | null | undefined>();
  private readonly sources = new WeakMap<WorkflowTimelineEventDraft, number>();

  constructor(private readonly file: OutputBookmarksFile | undefined) {
    for (const { anchor } of file?.bookmarks ?? [])
      this.sequences.set(anchor.sequence, undefined);
  }

  track(
    source: number,
    draft: WorkflowTimelineEventDraft
  ): WorkflowTimelineEventDraft {
    if (this.sequences.has(source)) this.sources.set(draft, source);
    return draft;
  }

  record(
    drafts: readonly WorkflowTimelineEventDraft[],
    events: readonly WorkflowTimelineEvent[]
  ): void {
    if (this.sequences.size === 0) return;
    for (const [index, draft] of drafts.entries()) {
      const source = this.sources.get(draft);
      if (source === undefined) continue;
      // A duplicate source sequence is ambiguous, even though both new ones
      // are valid sequences in the imported timeline.
      this.sequences.set(
        source,
        this.sequences.get(source) === undefined ? events[index].sequence : null
      );
    }
  }

  async write(
    runDir: string,
    label: string,
    warnings: string[]
  ): Promise<void> {
    if (!this.file) return;
    const bookmarks = this.file.bookmarks.flatMap((bookmark) => {
      const sequence = this.sequences.get(bookmark.anchor.sequence);
      return sequence == null
        ? []
        : [{ ...bookmark, anchor: { ...bookmark.anchor, sequence } }];
    });
    const omitted = this.file.bookmarks.length - bookmarks.length;
    if (omitted > 0)
      warnings.push(
        `Left out ${omitted} of the output bookmarks for ${label} because their timeline events were missing or ambiguous.`
      );
    if (bookmarks.length === 0) return;
    const filePath = path.join(runDir, TIMELINE_STORAGE_FILES.BOOKMARKS);
    try {
      await writeFileAtomic(
        filePath,
        JSON.stringify({ ...this.file, bookmarks }, null, 2),
        runStateWriteOptions(filePath, "RunBundleBookmarkImport")
      );
    } catch {
      warnings.push(
        `Left out ${bookmarks.length} of the output bookmarks for ${label} because ${TIMELINE_STORAGE_FILES.BOOKMARKS} could not be written.`
      );
    }
  }
}
